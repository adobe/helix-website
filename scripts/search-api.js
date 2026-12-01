const REQUEST_TIMEOUT_MS = 6000;
const SEARCH_CACHE_MAX = 50;
const SEARCH_RESULT_LIMIT = 24;
// the index is chunked, so fetch a few more hits than shown to fill the list after deduplication
const SEARCH_FETCH_LIMIT = 25;

// Content AI proxy: Cloudflare Worker in workers/content-ai-proxy (`wrangler deploy`).
// The API key is held by the worker only.
const CONTENT_AI_ENDPOINT = 'https://content-ai-proxy.adobeaem.workers.dev';
// Local worker started with `npx wrangler dev` in workers/content-ai-proxy.
const LOCAL_ENDPOINT = 'http://localhost:8787';

/**
 * Only request the fields the result cards use (no Markdown body or structured data).
 */
const SEARCH_RESULT_FIELDS = [
  'metadata.title',
  'metadata.description',
  'metadata.source',
  'metadata.canonical_url',
  'metadata.meta.image',
];

const searchCache = new Map();

const STOP_WORDS = new Set(['and', 'but', 'can', 'eds', 'for', 'how', 'the', 'use', 'what', 'aem', 'with', 'from', 'into']);

function getEndpoint() {
  return window.location.hostname === 'localhost' ? LOCAL_ENDPOINT : CONTENT_AI_ENDPOINT;
}

/**
 * Extracts normalized highlight terms from a raw query string.
 * @param {string} queryText
 * @returns {string[]}
 */
export function extractSearchTerms(queryText) {
  const raw = String(queryText || '').toLowerCase().trim();
  if (!raw) return [];
  const filtered = raw
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 2 && !STOP_WORDS.has(t));
  if (filtered.length > 0) {
    return [...new Set(filtered)];
  }
  return [...new Set(raw.split(/\s+/).map((t) => t.trim()).filter((t) => t.length >= 2))];
}

function buildFulltextQuery(text) {
  return {
    type: 'fulltext',
    text,
    options: {
      operator: 'AND',
      matchStrategy: 'COMBINED_FIELDS',
      fields: [
        { name: 'title', boost: 3.0 },
        { name: 'source', boost: 2.0 },
        { name: 'description', boost: 1.5 },
        { name: 'text', boost: 1.0 },
      ],
    },
  };
}

/**
 * Builds the Content AI search query:
 * - For single-term queries (< 2 words): executes keyword-only (`fulltext`) search.
 * - For multi-term queries (>= 2 words): executes Hybrid Search (`composite` OR)
 *   combining `vector` in `FAST` quality mode (`qualityConfig: { quality: 'FAST' }`)
 *   and field-boosted `fulltext`.
 * The content source is set by the proxy, not by the browser.
 * @param {string} text
 * @returns {Object}
 */
export function buildHybridQuery(text) {
  const trimmed = String(text || '').trim();
  const termCount = trimmed.split(/\s+/).filter(Boolean).length;
  const fulltext = buildFulltextQuery(trimmed);

  // < 2 terms: keyword search only (no kNN vector query)
  if (termCount < 2) {
    return fulltext;
  }

  // >= 2 terms: Hybrid Search with kNN vector query in FAST mode
  return {
    type: 'composite',
    operator: 'OR',
    queries: [
      {
        type: 'vector',
        text: trimmed,
        options: {
          similarity: 0.4,
          boost: 15.0,
          qualityConfig: {
            quality: 'FAST',
          },
        },
      },
      fulltext,
    ],
  };
}

function normalizeResultPath(rawUrl) {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl, 'https://www.aem.live');
    return u.pathname || '/';
  } catch (e) {
    return String(rawUrl).split('?')[0];
  }
}

function mapResultItem(result) {
  const meta = result.data?.metadata || {};
  // Alias pages (e.g. /previous/...) point to their canonical page, so both collapse into one.
  const path = normalizeResultPath(meta.canonical_url || meta.source);
  const title = String(meta.title || '').trim();
  if (!path || !title) {
    return null;
  }
  return {
    title,
    description: String(meta.description || '').trim(),
    path,
    image: meta.meta?.image || '/default-meta-image.jpg',
  };
}

// The index is chunked, so one page can match several times. Results arrive sorted by
// relevance; keep the first (best) hit per page and preserve Content AI's ranking.
function deduplicateItems(rawResults) {
  const byPath = new Map();
  (rawResults || []).forEach((r) => {
    const mapped = mapResultItem(r);
    if (mapped && !byPath.has(mapped.path)) {
      byPath.set(mapped.path, mapped);
    }
  });
  return [...byPath.values()];
}

/**
 * Executes a search query against Adobe Content AI Search for aem.live.
 * Requests only the required `resultFields` (`SEARCH_RESULT_FIELDS`).
 * @param {string} queryText
 * @returns {Promise<{items: Array, terms: string[]}>}
 */
export async function fetchContentAISearch(queryText) {
  const trimmed = String(queryText || '').trim();
  const terms = extractSearchTerms(trimmed);

  if (!trimmed) {
    return { items: [], terms: [] };
  }

  const cacheKey = trimmed.toLowerCase();
  if (searchCache.has(cacheKey)) {
    return searchCache.get(cacheKey);
  }

  const body = {
    query: buildHybridQuery(trimmed),
    queryOptions: {
      pagination: { limit: SEARCH_FETCH_LIMIT },
      resultFields: {
        includes: SEARCH_RESULT_FIELDS,
      },
    },
  };

  try {
    const resp = await fetch(getEndpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!resp.ok) throw new Error(`Search service error (${resp.status})`);
    const { results } = await resp.json();
    const result = { items: deduplicateItems(results).slice(0, SEARCH_RESULT_LIMIT), terms };
    if (searchCache.size >= SEARCH_CACHE_MAX) {
      searchCache.delete(searchCache.keys().next().value);
    }
    searchCache.set(cacheKey, result);
    return result;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[content-ai] Search error:', err.message);
    return { items: [], terms };
  }
}
