/* global describe it beforeEach afterEach */

import { expect } from '@esm-bundle/chai';
import sinon from 'sinon';
import worker from '../../workers/content-ai-proxy/src/index.js';

const env = {
  CONTENT_AI_BASE_URL: 'https://cai.test/adobe/contentAI/',
  CONTENT_AI_API_KEY: 'SECRET',
  CONTENT_SOURCE: 'aem-live-v2',
};

// Browsers strip `Origin` from constructed Requests, so tests use a minimal request object.
function request(body, { origin = 'https://www.aem.live', method = 'POST' } = {}) {
  return {
    method,
    headers: { get: (name) => (name.toLowerCase() === 'origin' ? origin : null) },
    json: async () => body,
  };
}

describe('content-ai-proxy worker', () => {
  let fetchStub;

  beforeEach(() => {
    fetchStub = sinon.stub(window, 'fetch');
  });

  afterEach(() => {
    fetchStub.restore();
  });

  it('answers CORS preflight for allowed origins only', async () => {
    const ok = await worker.fetch(request(null, { method: 'OPTIONS' }), env);
    expect(ok.status).to.equal(204);
    expect(ok.headers.get('Access-Control-Allow-Origin')).to.equal('https://www.aem.live');

    const denied = await worker.fetch(request(null, { method: 'OPTIONS', origin: 'https://evil.test' }), env);
    expect(denied.status).to.equal(403);
    expect(denied.headers.get('Access-Control-Allow-Origin')).to.equal(null);
  });

  it('allows helix-website branch previews and localhost', async () => {
    fetchStub.resolves(new Response('{}'));
    const preview = await worker.fetch(request({ query: {} }, { origin: 'https://feat-x--helix-website--adobe.aem.page' }), env);
    const local = await worker.fetch(request({ query: {} }, { origin: 'http://localhost:3000' }), env);
    expect(preview.status).to.equal(200);
    expect(local.status).to.equal(200);
  });

  it('rejects previews of forks', async () => {
    const res = await worker.fetch(request({ query: {} }, { origin: 'https://main--helix-website--attacker.aem.page' }), env);
    expect(res.status).to.equal(403);
    expect(fetchStub.called).to.equal(false);
  });

  it('only forwards metadata result fields and rejects oversized queries', async () => {
    fetchStub.resolves(new Response('{}'));
    await worker.fetch(request({
      query: { type: 'fulltext', text: 'x' },
      queryOptions: { resultFields: { includes: ['metadata.title', 'text', '*'] } },
    }), env);
    expect(JSON.parse(fetchStub.firstCall.args[1].body).queryOptions.resultFields)
      .to.deep.equal({ includes: ['metadata.title'] });

    const tooLong = await worker.fetch(request({ query: { type: 'fulltext', text: 'x'.repeat(5000) } }), env);
    expect(tooLong.status).to.equal(400);
    expect(fetchStub.calledOnce).to.equal(true);
  });

  it('rejects foreign origins without calling Content AI', async () => {
    const res = await worker.fetch(request({ query: {} }, { origin: 'https://evil.test' }), env);
    expect(res.status).to.equal(403);
    expect(fetchStub.called).to.equal(false);
  });

  it('forwards search with the server-side key, pinned source and capped limit', async () => {
    fetchStub.resolves(new Response('{"results":[]}', { status: 200 }));
    const res = await worker.fetch(request({
      query: { type: 'fulltext', text: 'sidekick' },
      contentSource: { name: 'macktrucks' },
      queryOptions: { pagination: { limit: 500 }, resultFields: { includes: ['metadata.title'] } },
    }), env);

    const [url, options] = fetchStub.firstCall.args;
    const body = JSON.parse(options.body);
    expect(res.status).to.equal(200);
    expect(url).to.equal('https://cai.test/adobe/contentAI/content-sources/search');
    expect(options.headers['x-api-key']).to.equal('SECRET');
    expect(body.contentSource).to.deep.equal({ name: 'aem-live-v2' });
    expect(body.queryOptions.pagination.limit).to.equal(50);
    expect(body.queryOptions.resultFields).to.deep.equal({ includes: ['metadata.title'] });
  });

  it('streams gensearch responses through unchanged', async () => {
    const upstream = 'data: {"type":"STREAMING","result":"Hi"}\n\ndata: {"type":"END","result":"Hi"}\n\n';
    fetchStub.resolves(new Response(upstream, { headers: { 'Content-Type': 'text/event-stream' } }));
    const res = await worker.fetch(request({ mode: 'gensearch', query: 'what is sidekick' }), env);

    const [url, options] = fetchStub.firstCall.args;
    expect(url).to.equal('https://cai.test/adobe/contentAI/content-sources/gensearch/stream');
    expect(JSON.parse(options.body)).to.deep.equal({ contentSource: { name: 'aem-live-v2' }, query: 'what is sidekick' });
    expect(res.headers.get('Content-Type')).to.include('text/event-stream');
    expect(await res.text()).to.equal(upstream);
  });

  it('returns an EMPTY event for invalid questions or upstream errors', async () => {
    const tooShort = await worker.fetch(request({ mode: 'gensearch', query: 'a' }), env);
    expect(await tooShort.text()).to.include('"EMPTY"');
    expect(fetchStub.called).to.equal(false);

    fetchStub.resolves(new Response('', { status: 500 }));
    const failed = await worker.fetch(request({ mode: 'gensearch', query: 'what is sidekick' }), env);
    expect(await failed.text()).to.include('"EMPTY"');
  });

  it('reports a misconfigured proxy', async () => {
    const res = await worker.fetch(request({ query: {} }), { ...env, CONTENT_AI_API_KEY: '' });
    expect(res.status).to.equal(500);
  });

  it('rate-limits per client IP with a stricter limit for gensearch', async () => {
    const search = { limit: sinon.stub().resolves({ success: true }) };
    const gensearch = { limit: sinon.stub().resolves({ success: false }) };
    const limited = { ...env, SEARCH_LIMITER: search, GENSEARCH_LIMITER: gensearch };
    fetchStub.resolves(new Response('{}'));

    const ok = await worker.fetch(request({ query: {} }), limited);
    expect(ok.status).to.equal(200);
    expect(search.limit.calledOnce).to.equal(true);

    const blocked = await worker.fetch(request({ mode: 'gensearch', query: 'what is sidekick' }), limited);
    expect(blocked.status).to.equal(429);
    expect(blocked.headers.get('Retry-After')).to.equal('60');
    expect(blocked.headers.get('Access-Control-Allow-Origin')).to.equal('https://www.aem.live');
    expect(fetchStub.calledOnce).to.equal(true);
  });
});
