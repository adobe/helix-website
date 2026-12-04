/* global describe it beforeEach afterEach */

import { expect } from '@esm-bundle/chai';
import sinon from 'sinon';
import {
  buildHybridQuery,
  extractSearchTerms,
  fetchContentAISearch,
  isRefusalText,
  streamContentAISummary,
} from '../../scripts/search-api.js';

// Tests run on localhost, so requests go to the local worker.
const ENDPOINT = 'http://localhost:8787';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sseResponse(events) {
  // same format as Content AI: an `event:` and a `data:` line per event, CRLF line endings
  const text = events.map((e) => `event: message\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join('');
  return new Response(text, { headers: { 'Content-Type': 'text/event-stream' } });
}

function hit(path, title, extra = {}) {
  return {
    score: 1,
    ...extra,
    data: { metadata: { title, source: `https://www.aem.live${path}`, ...extra.meta } },
  };
}

describe('search-api', () => {
  let fetchStub;

  beforeEach(() => {
    fetchStub = sinon.stub(window, 'fetch');
  });

  afterEach(() => {
    fetchStub.restore();
  });

  describe('extractSearchTerms', () => {
    it('drops stop words and short terms', () => {
      expect(extractSearchTerms('How to use the Sidekick')).to.deep.equal(['sidekick']);
    });

    it('falls back to short terms if nothing else is left', () => {
      expect(extractSearchTerms('ue js')).to.deep.equal(['ue', 'js']);
    });

    it('returns an empty list for empty input', () => {
      expect(extractSearchTerms('   ')).to.deep.equal([]);
    });
  });

  describe('buildHybridQuery', () => {
    it('uses keyword search only for single terms', () => {
      const query = buildHybridQuery('sidekick');
      expect(query.type).to.equal('fulltext');
      expect(query.options.matchStrategy).to.equal('COMBINED_FIELDS');
    });

    it('combines vector and keyword search for multiple terms', () => {
      const query = buildHybridQuery('configure sidekick');
      expect(query.type).to.equal('composite');
      expect(query.operator).to.equal('OR');
      expect(query.queries[0].type).to.equal('vector');
      expect(query.queries[0].options.qualityConfig.quality).to.equal('FAST');
      expect(query.queries[1].type).to.equal('fulltext');
    });
  });

  describe('isRefusalText', () => {
    it('detects refusals including curly apostrophes', () => {
      expect(isRefusalText('I\u2019m sorry, I cannot help.')).to.equal(true);
      expect(isRefusalText('Leider kann ich das nicht beantworten.')).to.equal(true);
      expect(isRefusalText('')).to.equal(true);
    });

    it('accepts regular answers', () => {
      expect(isRefusalText('The sidekick is a browser extension.')).to.equal(false);
    });
  });

  describe('fetchContentAISearch', () => {
    it('posts to the proxy without API key or content source and maps results', async () => {
      fetchStub.resolves(jsonResponse({
        results: [
          hit('/docs/sidekick', 'Sidekick', { score: 0.5 }),
          hit('/docs/sidekick', 'Sidekick duplicate', { score: 0.2 }),
          hit('/docs/untitled', ''),
        ],
      }));

      const { items, terms } = await fetchContentAISearch('sidekick mapping');
      const [url, options] = fetchStub.firstCall.args;
      const body = JSON.parse(options.body);

      expect(url).to.equal(ENDPOINT);
      expect(options.headers).to.not.have.property('x-api-key');
      expect(body).to.not.have.property('contentSource');
      expect(body.queryOptions.resultFields.includes).to.deep.equal([
        'metadata.title', 'metadata.description', 'metadata.source',
        'metadata.canonical_url', 'metadata.meta.image',
      ]);
      expect(Object.keys(items[0])).to.deep.equal(['title', 'description', 'path', 'image']);
      expect(items.map((i) => i.path)).to.deep.equal(['/docs/sidekick']);
      expect(items[0].title).to.equal('Sidekick');
      expect(terms).to.deep.equal(['sidekick', 'mapping']);
    });

    it('keeps Content AI ranking and the first hit per page', async () => {
      fetchStub.resolves(jsonResponse({
        results: [
          hit('/docs/b', 'B', { score: 0.9 }),
          hit('/docs/a', 'A', { score: 0.8 }),
          hit('/docs/b', 'B chunk', { score: 0.7 }),
        ],
      }));
      const { items } = await fetchContentAISearch('ranking order');
      expect(items.map((i) => i.title)).to.deep.equal(['B', 'A']);
    });

    it('merges alias pages into their canonical page', async () => {
      fetchStub.resolves(jsonResponse({
        results: [{
          data: { metadata: { title: 'Using AEM Sidekick', source: 'https://www.aem.live/previous/sidekick', canonical_url: 'https://www.aem.live/docs/sidekick' } },
        }, hit('/docs/sidekick', 'Using AEM Sidekick')],
      }));
      const { items } = await fetchContentAISearch('alias pages');
      expect(items.map((i) => i.path)).to.deep.equal(['/docs/sidekick']);
    });

    it('caches identical queries', async () => {
      fetchStub.resolves(jsonResponse({ results: [hit('/docs/cache', 'Cache')] }));
      await fetchContentAISearch('cache test');
      await fetchContentAISearch('Cache Test');
      expect(fetchStub.callCount).to.equal(1);
    });

    it('returns no results on service errors', async () => {
      fetchStub.resolves(jsonResponse({ title: 'Bad request' }, 400));
      const result = await fetchContentAISearch('broken query');
      expect(result.items).to.deep.equal([]);
    });

    it('skips the request for empty queries', async () => {
      const result = await fetchContentAISearch('  ');
      expect(result.items).to.deep.equal([]);
      expect(fetchStub.called).to.equal(false);
    });
  });

  describe('streamContentAISummary', () => {
    const answer = 'The sidekick is a browser extension that lets authors preview and publish content. '
      + 'It is configured per project and can be extended with custom plugins for your workflow.';

    it('sends gensearch mode to the proxy and returns citations', async () => {
      fetchStub.resolves(sseResponse([
        { type: 'START' },
        { type: 'STREAMING', result: answer },
        { type: 'END', result: answer, hits: [{ metadata: { url: 'https://www.aem.live/docs/sidekick', title: 'Sidekick' } }] },
      ]));
      const onChunk = sinon.spy();
      const onEnd = sinon.spy();
      const onEmpty = sinon.spy();

      await streamContentAISummary('what is sidekick', { onChunk, onEnd, onEmpty });

      const [url, options] = fetchStub.firstCall.args;
      const body = JSON.parse(options.body);
      expect(url).to.equal(ENDPOINT);
      expect(options.headers).to.not.have.property('x-api-key');
      expect(body).to.deep.equal({ mode: 'gensearch', query: 'what is sidekick' });
      expect(onEnd.calledOnceWith(answer.trim())).to.equal(true);
      expect(onEnd.firstCall.args[1]).to.deep.equal([{ title: 'Sidekick', url: '/docs/sidekick' }]);
      expect(onEmpty.called).to.equal(false);
    });

    it('derives citation titles from the URL when hits have none', async () => {
      fetchStub.resolves(sseResponse([
        {
          type: 'END',
          result: answer,
          hits: [
            { metadata: { url: 'https://www.aem.live/developer/sidekick-development' } },
            { metadata: { url: 'https://www.aem.live/docs/byo-cdn-setup' } },
            { metadata: { url: '/docs/sidekick', title: 'Sidekick' } },
          ],
        },
      ]));
      const onEnd = sinon.spy();
      const onEmpty = sinon.spy();
      await streamContentAISummary('untitled citations', { onEnd, onEmpty });
      expect(onEmpty.called).to.equal(false);
      expect(onEnd.firstCall.args[1]).to.deep.equal([
        { title: 'Sidekick Development', url: '/developer/sidekick-development' },
        { title: 'BYO CDN Setup', url: '/docs/byo-cdn-setup' },
        { title: 'Sidekick', url: '/docs/sidekick' },
      ]);
    });

    it('renders text before the answer is complete (real streaming)', async () => {
      const encoder = new TextEncoder();
      let push;
      const stream = new ReadableStream({ start(c) { push = c; } });
      fetchStub.resolves(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
      const onChunk = sinon.spy();
      const onEnd = sinon.spy();

      const done = streamContentAISummary('streaming check', { onChunk, onEnd });
      push.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'STREAMING', result: answer })}\n\n`));
      await new Promise((r) => { setTimeout(r, 20); });

      expect(onChunk.calledWith(answer)).to.equal(true);
      expect(onEnd.called).to.equal(false);

      push.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'END', result: answer, hits: [{ metadata: { url: '/docs/sidekick', title: 'Sidekick' } }] })}\n\n`));
      push.close();
      await done;
      expect(onEnd.calledOnce).to.equal(true);
    });

    it('calls no callback when the request is aborted', async () => {
      fetchStub.callsFake((url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      }));
      const callbacks = { onChunk: sinon.spy(), onEnd: sinon.spy(), onEmpty: sinon.spy() };
      const controller = new AbortController();
      const done = streamContentAISummary('aborted question', callbacks, controller.signal);
      controller.abort();
      await done;
      expect(Object.values(callbacks).some((cb) => cb.called)).to.equal(false);
    });

    it('treats refusals as empty', async () => {
      fetchStub.resolves(sseResponse([
        { type: 'END', result: 'I am sorry, I do not have enough information.', hits: [{ metadata: { url: '/docs/a' } }] },
      ]));
      const onEnd = sinon.spy();
      const onEmpty = sinon.spy();
      await streamContentAISummary('unknown topic', { onEnd, onEmpty });
      expect(onEnd.called).to.equal(false);
      expect(onEmpty.calledOnce).to.equal(true);
    });

    it('treats answers without citations as empty', async () => {
      fetchStub.resolves(sseResponse([{ type: 'END', result: answer, hits: [] }]));
      const onEnd = sinon.spy();
      const onEmpty = sinon.spy();
      await streamContentAISummary('no sources', { onEnd, onEmpty });
      expect(onEnd.called).to.equal(false);
      expect(onEmpty.calledOnce).to.equal(true);
    });

    it('reports empty on HTTP errors', async () => {
      fetchStub.resolves(new Response('', { status: 500 }));
      const onEmpty = sinon.spy();
      await streamContentAISummary('server down', { onEmpty });
      expect(onEmpty.calledOnce).to.equal(true);
    });

    it('does not call the service for too short queries', async () => {
      const onEmpty = sinon.spy();
      await streamContentAISummary('a', { onEmpty });
      expect(fetchStub.called).to.equal(false);
      expect(onEmpty.calledOnce).to.equal(true);
    });
  });
});
