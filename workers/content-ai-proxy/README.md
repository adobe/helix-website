# Content AI proxy (Cloudflare Worker)

Proxy between www.aem.live and Adobe Content AI. It keeps the Content AI API key out of the
browser, only answers www.aem.live, adobe/helix-website previews and localhost, pins the content source to `aem-live-v2`, rate-limits
each client IP and streams generative summaries through to the browser as they are generated.

Used by `scripts/search-api.js` (`CONTENT_AI_ENDPOINT`; on `localhost` it uses
`http://localhost:8787` automatically).

## Local development

```bash
cd workers/content-ai-proxy
echo "CONTENT_AI_API_KEY=<your key>" > .dev.vars   # git-ignored
npx wrangler dev                                  # http://localhost:8787
```

In a second terminal, from the repository root:

```bash
npx -y @adobe/aem-cli up --no-open --url https://main--helix-website--adobe.aem.live
```

Open http://localhost:3000 and search on the home page or in the docs sidebar.

## Deployment

```bash
cd workers/content-ai-proxy
npx wrangler secret put CONTENT_AI_API_KEY
npx wrangler deploy
```

`scripts/search-api.js` expects the worker at `https://content-ai-proxy.adobeaem.workers.dev`
(`CONTENT_AI_ENDPOINT`). If it is deployed under a different URL, update that constant.
Search on aem.page / aem.live only works once the worker is deployed.

## Configuration

| Name | Type | Description |
|---|---|---|
| `CONTENT_AI_API_KEY` | secret | Content AI API key |
| `CONTENT_AI_BASE_URL` | var | `https://author-pXXX-eYYY.adobeaemcloud.com/adobe/contentAI` |
| `CONTENT_SOURCE` | var | Content source name, default `aem-live-v2` |

## Rate limits

The origin check only keeps other websites from calling the proxy from a browser. Scripts can
send any `Origin` header, so the per-IP rate limits below are the actual protection against abuse.

Configured in `wrangler.toml` per client IP (`CF-Connecting-IP`):

| Binding | Used for | Default |
|---|---|---|
| `SEARCH_LIMITER` | search | 60 requests / minute |
| `GENSEARCH_LIMITER` | generative summaries | 10 requests / minute |

Exceeding a limit returns `429` with `Retry-After: 60`; the page then shows its empty state.

## Request contract

- Search: `POST { query, queryOptions? }` → Content AI search JSON (limit capped at 50, only `metadata.*` result fields)
- Summary: `POST { mode: "gensearch", query: "question" }` → `text/event-stream`
