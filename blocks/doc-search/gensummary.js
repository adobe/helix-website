import { streamContentAISummary } from '../../scripts/search-api.js';
import createTag from '../../utils/tag.js';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// links to aem.live stay on the current site (e.g. previews), other links open in a new tab
function renderLink(url, label) {
  const u = new URL(url, 'https://www.aem.live');
  const href = ['www.aem.live', 'aem.live'].includes(u.hostname) ? `${u.pathname}${u.search}${u.hash}` : url;
  const target = href.startsWith('/') ? '' : ' target="_blank" rel="noopener"';
  return `<a class="doc-search-ai-inline-source" href="${escapeHtml(href)}"${target}>${escapeHtml(label)}</a>`;
}

function formatInline(line) {
  // links and code are rendered first and kept out of the escaping and emphasis steps
  const kept = [];
  const keep = (html) => {
    kept.push(html);
    return `\uE000${kept.length - 1}\uE000`;
  };
  const text = line
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, (_, label, url) => keep(renderLink(url, label.trim())))
    // a URL alone in backticks is still a link; other inline code stays code, URLs included
    .replace(/`(https?:\/\/[^\s<>`"]+)`/g, (_, url) => keep(renderLink(url, url)))
    .replace(/`([^`]+)`/g, (_, code) => keep(`<code>${escapeHtml(code)}</code>`))
    .replace(/https?:\/\/[^\s<>`"]*[^\s<>`".,;:!?)\]]/g, (url) => keep(renderLink(url, url)));
  return escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\s](?:[^*]*[^*\s])?)\*/g, '<em>$1</em>')
    .replace(/\uE000(\d+)\uE000/g, (_, i) => kept[i]);
}

/**
 * Converts the Markdown answer into safe HTML: paragraphs, headings, bullet and numbered
 * lists, code blocks, inline code, bold, italic and links.
 * @param {string} markdown
 * @param {boolean} [isStreaming] hides a link that is still being written
 * @returns {string}
 */
export function renderSummaryMarkdown(markdown, isStreaming = false) {
  const source = isStreaming ? markdown.replace(/\[[^\]]*(\]\([^)]*)?$/, '') : markdown;
  const html = [];
  let listTag = null; // 'ul' or 'ol' while inside a list
  let code = null; // lines of the current ``` block

  const closeList = () => {
    if (listTag) html.push(`</${listTag}>`);
    listTag = null;
  };

  source.replace(/\r\n?/g, '\n').split('\n').forEach((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      if (code) {
        html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
        code = null;
      } else {
        closeList();
        code = [];
      }
      return;
    }
    if (code) {
      code.push(line);
      return;
    }

    const item = trimmed.match(/^(?:([-*])|\d+[.)])\s+(.*)$/);
    if (item) {
      const tag = item[1] ? 'ul' : 'ol';
      if (listTag !== tag) {
        closeList();
        html.push(`<${tag}>`);
        listTag = tag;
      }
      html.push(`<li>${formatInline(item[2])}</li>`);
      return;
    }

    closeList();
    const heading = trimmed.match(/^#{1,4}\s+(.*)$/);
    if (heading) html.push(`<h4>${formatInline(heading[1])}</h4>`);
    else if (trimmed) html.push(`<p>${formatInline(trimmed)}</p>`);
  });

  // a code block that is still being streamed is shown as well
  if (code) html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
  closeList();
  return html.join('');
}

function createSummaryBox(results) {
  results.querySelector('.doc-search-ai-summary')?.remove();

  const box = createTag('li', {
    class: 'doc-search-ai-summary',
    'data-state': 'loading',
    'aria-live': 'polite',
    'aria-busy': 'true',
  });
  box.innerHTML = `
    <div class="doc-search-ai-header">
      <span class="doc-search-ai-badge">AI Summary</span>
      <span class="doc-search-ai-status">Synthesizing answer from aem.live documentation…</span>
    </div>
    <div class="doc-search-ai-body">
      <div class="doc-search-ai-content">
        <div class="doc-search-ai-skeleton" aria-label="Loading AI summary"><span></span><span></span><span></span></div>
      </div>
      <div class="doc-search-ai-fade"></div>
    </div>
    <div class="doc-search-ai-footer" hidden>
      <button type="button" class="doc-search-ai-toggle" aria-expanded="false" hidden>Show more</button>
      <div class="doc-search-ai-sources"></div>
    </div>`;

  const body = box.querySelector('.doc-search-ai-body');
  const toggle = box.querySelector('.doc-search-ai-toggle');
  toggle.addEventListener('click', () => {
    const expanded = !body.classList.toggle('is-collapsed');
    toggle.setAttribute('aria-expanded', expanded);
    toggle.textContent = expanded ? 'Show less' : 'Show more';
  });

  results.prepend(box);
  results.setAttribute('aria-hidden', false);
  results.classList.add('open');
  return box;
}

/**
 * Streams an AI summary for the query into the homepage results popup.
 * A new query aborts the previous one; so does hiding the results (see doc-search.js).
 * @param {string} query
 * @param {HTMLElement} results - Results container.
 */
export default function runGenerativeSummary(query, results) {
  results.summaryController?.abort();
  results.summaryController = new AbortController();

  const box = createSummaryBox(results);
  const status = box.querySelector('.doc-search-ai-status');
  const content = box.querySelector('.doc-search-ai-content');
  const done = (state) => {
    box.dataset.state = state;
    box.setAttribute('aria-busy', false);
  };

  streamContentAISummary(query, {
    onChunk: (text) => {
      box.dataset.state = 'streaming';
      status.textContent = 'Streaming answer…';
      content.innerHTML = renderSummaryMarkdown(text, true);
    },
    onEnd: (text, citations) => {
      done('done');
      status.textContent = 'Generated from aem.live documentation';
      content.innerHTML = renderSummaryMarkdown(text);
      box.querySelector('.doc-search-ai-sources').innerHTML = `<span class="doc-search-ai-sources-label">Sources:</span>${
        citations.map((c, i) => `<a class="doc-search-ai-citation" href="${escapeHtml(c.url)}"><span class="doc-search-ai-citation-num">${i + 1}</span>${escapeHtml(c.title)}</a>`).join('')}`;
      box.querySelector('.doc-search-ai-footer').hidden = false;
      if (text.length > 650 || text.split('\n').length > 10) {
        box.querySelector('.doc-search-ai-body').classList.add('is-collapsed');
        box.querySelector('.doc-search-ai-toggle').hidden = false;
      }
    },
    onEmpty: () => {
      done('empty');
      content.innerHTML = `
        <div class="doc-search-ai-empty">
          <span>Nothing relevant found. We didn't find a good match for your query.</span>
          <a class="doc-search-ai-doc-search-link" href="/docs/?q=${encodeURIComponent(query)}"><span>Search &ldquo;<strong>${escapeHtml(query)}</strong>&rdquo; in documentation</span></a>
        </div>`;
    },
  }, results.summaryController.signal);
}
