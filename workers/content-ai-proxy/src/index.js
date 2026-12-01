/**
 * Cloudflare Worker proxy for Adobe Content AI search and generative summaries on www.aem.live.
 *
 * - Keeps the Content AI API key server-side (secret `CONTENT_AI_API_KEY`).
 * - Only accepts browser requests from allowed origins (CORS). Non-browser clients can fake
 *   `Origin`, so the per-IP rate limits are the actual abuse protection.
 * - Pins the content source, caps result sizes and only returns metadata fields, so the key
 *   cannot be used for anything else.
 * - Streams gensearch answers through unchanged, chunk by chunk (Server-Sent Events).
 * - Rate-limits each client IP (bindings `SEARCH_LIMITER` and `GENSEARCH_LIMITER`).
 *
 * Request contract (POST JSON):
 * - Search:    { query: {...}, queryOptions?: { pagination?: { limit }, resultFields? } }
 * - Gensearch: { mode: 'gensearch', query: 'question text' }
 */

const ALLOWED_ORIGINS = [
  /^https:\/\/www\.aem\.live$/,
  /^https:\/\/[a-z0-9-]+--helix-website--adobe\.aem\.(page|live)$/,
  /^http:\/\/localhost(:\d+)?$/,
];
const DEFAULT_CONTENT_SOURCE = 'aem-live-v2';
const MAX_RESULT_LIMIT = 50;
const MAX_QUESTION_LENGTH = 500;
// generous for the hybrid query (text appears twice), blocks oversized queries
const MAX_QUERY_JSON_LENGTH = 3000;
// only metadata may be requested, never page bodies
const ALLOWED_RESULT_FIELD = /^metadata\.[\w.]+$/;
const SSE_EMPTY = 'data: {"type":"EMPTY"}\n\n';

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

// True if the client IP is over its limit. Without a binding (e.g. in tests) nothing is limited.
async function isRateLimited(limiter, request) {
  if (!limiter) return false;
  const key = request.headers.get('CF-Connecting-IP') || 'unknown';
  const { success } = await limiter.limit({ key });
  return !success;
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

function sse(stream, headers) {
  return new Response(stream, {
    status: 200,
    headers: {
      ...headers,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
    },
  });
}

async function handleGensearch(body, upstream, headers) {
  const question = typeof body.query === 'string' ? body.query.trim() : '';
  if (question.length < 2 || question.length > MAX_QUESTION_LENGTH) {
    return sse(SSE_EMPTY, headers);
  }
  const res = await fetch(`${upstream.baseUrl}/content-sources/gensearch/stream`, {
    method: 'POST',
    headers: { ...upstream.headers, Accept: 'text/event-stream' },
    body: JSON.stringify({ contentSource: upstream.source, query: question }),
  });
  if (!res.ok || !res.body) {
    return sse(SSE_EMPTY, headers);
  }
  // Pass the upstream stream through as-is so the browser receives every chunk immediately.
  return sse(res.body, headers);
}

async function handleSearch(body, upstream, headers) {
  if (!body.query || typeof body.query !== 'object') {
    return json({ error: 'Missing query' }, 400, headers);
  }
  if (JSON.stringify(body.query).length > MAX_QUERY_JSON_LENGTH) {
    return json({ error: 'Query too long' }, 400, headers);
  }
  const options = body.queryOptions || {};
  const requested = Number(options.pagination && options.pagination.limit) || 25;
  const requestedFields = options.resultFields && options.resultFields.includes;
  const includes = (Array.isArray(requestedFields) ? requestedFields : [])
    .filter((f) => typeof f === 'string' && ALLOWED_RESULT_FIELD.test(f));
  const queryOptions = {
    pagination: { limit: Math.min(requested, MAX_RESULT_LIMIT) },
    resultFields: { includes: includes.length ? includes : ['metadata.title', 'metadata.source'] },
  };
  const res = await fetch(`${upstream.baseUrl}/content-sources/search`, {
    method: 'POST',
    headers: upstream.headers,
    body: JSON.stringify({ contentSource: upstream.source, query: body.query, queryOptions }),
  });
  return new Response(res.body, {
    status: res.status,
    headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = ALLOWED_ORIGINS.some((re) => re.test(origin));
    const headers = allowed ? corsHeaders(origin) : {};

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: allowed ? 204 : 403, headers });
    }
    if (request.method !== 'POST') {
      return json({ error: 'Method not allowed' }, 405, headers);
    }
    if (!allowed) {
      return json({ error: 'Forbidden' }, 403, headers);
    }
    if (!env.CONTENT_AI_BASE_URL || !env.CONTENT_AI_API_KEY) {
      return json({ error: 'Proxy misconfigured' }, 500, headers);
    }

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return json({ error: 'Invalid JSON' }, 400, headers);
    }

    const isGensearch = body.mode === 'gensearch';
    const limiter = isGensearch ? env.GENSEARCH_LIMITER : env.SEARCH_LIMITER;
    if (await isRateLimited(limiter, request)) {
      return json({ error: 'Too many requests' }, 429, { ...headers, 'Retry-After': '60' });
    }

    const upstream = {
      baseUrl: env.CONTENT_AI_BASE_URL.replace(/\/+$/, ''),
      source: { name: env.CONTENT_SOURCE || DEFAULT_CONTENT_SOURCE },
      headers: { 'Content-Type': 'application/json', 'x-api-key': env.CONTENT_AI_API_KEY },
    };

    try {
      return isGensearch
        ? await handleGensearch(body, upstream, headers)
        : await handleSearch(body, upstream, headers);
    } catch (e) {
      return json({ error: 'Upstream request failed' }, 502, headers);
    }
  },
};
