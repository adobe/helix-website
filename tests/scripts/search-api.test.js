/* global describe it beforeEach afterEach */

import { expect } from '@esm-bundle/chai';
import sinon from 'sinon';
import {
  buildHybridQuery,
  extractSearchTerms,
  fetchContentAISearch,
} from '../../scripts/search-api.js';

// Tests run on localhost, so requests go to the local worker.
const ENDPOINT = 'http://localhost:8787';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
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
});
