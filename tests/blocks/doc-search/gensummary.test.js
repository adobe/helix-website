/* global describe it beforeEach afterEach */

import { expect } from '@esm-bundle/chai';
import sinon from 'sinon';
import runGenerativeSummary, { renderSummaryMarkdown } from '../../../blocks/doc-search/gensummary.js';

describe('gensummary', () => {
  describe('renderSummaryMarkdown', () => {
    it('renders paragraphs, headings, lists, code, bold and italic', () => {
      const html = renderSummaryMarkdown('## Setup\nUse **sidekick** with `aem up`, see *byo-cdn-setup*.\n- one\n- two');
      expect(html).to.equal(
        '<h4>Setup</h4><p>Use <strong>sidekick</strong> with <code>aem up</code>, see <em>byo-cdn-setup</em>.</p><ul><li>one</li><li>two</li></ul>',
      );
    });

    it('renders numbered lists and switches between list types', () => {
      const html = renderSummaryMarkdown('1. first\n2) second\n- bullet');
      expect(html).to.equal('<ol><li>first</li><li>second</li></ol><ul><li>bullet</li></ul>');
    });

    it('renders fenced code blocks verbatim and escaped', () => {
      const html = renderSummaryMarkdown('Run:\n```bash\naem up <dir>\n- not a list\n```\nDone.');
      expect(html).to.equal('<p>Run:</p><pre><code>aem up &lt;dir&gt;\n- not a list</code></pre><p>Done.</p>');
    });

    it('escapes HTML from the model output', () => {
      const html = renderSummaryMarkdown('<img src=x onerror=alert(1)> [x](javascript:alert(1))');
      expect(html).to.not.include('<img');
      expect(html).to.not.include('href="javascript:');
    });

    it('keeps aem.live links on the current site, including anchors', () => {
      const html = renderSummaryMarkdown('See [Config](https://www.aem.live/docs/config-service-setup#sidekick).');
      expect(html).to.include('href="/docs/config-service-setup#sidekick">Config</a>');
      expect(html).to.not.include('target="_blank"');
    });

    it('opens external and bare links in a new tab without trailing punctuation', () => {
      const html = renderSummaryMarkdown('See https://github.com/adobe/helix-website.');
      expect(html).to.include('href="https://github.com/adobe/helix-website" target="_blank" rel="noopener"');
      expect(html).to.include('</a>.');
    });

    it('keeps URLs inside inline code as code and ignores stray asterisks', () => {
      expect(renderSummaryMarkdown('Run `curl https://x.test/a` now.'))
        .to.equal('<p>Run <code>curl https://x.test/a</code> now.</p>');
      expect(renderSummaryMarkdown('Use `https://x.test/a`.')).to.include('href="https://x.test/a"');
      expect(renderSummaryMarkdown('2 * 3 * 4')).to.equal('<p>2 * 3 * 4</p>');
    });

    it('hides a link that is still being written and shows an unfinished code block while streaming', () => {
      expect(renderSummaryMarkdown('Read [the docs](https://www.aem', true)).to.equal('<p>Read</p>');
      expect(renderSummaryMarkdown('```\nnpm install', true)).to.equal('<pre><code>npm install</code></pre>');
    });
  });

  describe('runGenerativeSummary', () => {
    let results;
    let fetchStub;

    beforeEach(() => {
      document.body.innerHTML = '<ul class="doc-search-results"></ul>';
      results = document.querySelector('ul');
      fetchStub = sinon.stub(window, 'fetch');
    });

    afterEach(() => {
      fetchStub.restore();
    });

    it('shows a loading box right away', () => {
      fetchStub.returns(new Promise(() => {}));
      runGenerativeSummary('what is sidekick', results);
      const box = results.firstElementChild;
      expect(box.dataset.state).to.equal('loading');
      expect(box.querySelector('.doc-search-ai-skeleton')).to.not.equal(null);
      expect(results.classList.contains('open')).to.equal(true);
    });

    it('shows the answer with its sources', async () => {
      const answer = `Sidekick is a browser extension. ${'It helps authors preview and publish. '.repeat(5)}`;
      const end = { type: 'END', result: answer, hits: [{ metadata: { url: 'https://www.aem.live/docs/sidekick' } }] };
      fetchStub.resolves(new Response(`data: ${JSON.stringify(end)}\n\n`));
      runGenerativeSummary('what is sidekick', results);
      await new Promise((r) => { setTimeout(r, 20); });

      const box = results.querySelector('.doc-search-ai-summary');
      expect(box.dataset.state).to.equal('done');
      expect(box.querySelector('.doc-search-ai-content').textContent).to.include('browser extension');
      const source = box.querySelector('.doc-search-ai-citation');
      expect(source.getAttribute('href')).to.equal('/docs/sidekick');
      expect(source.textContent).to.equal('1Sidekick');
    });

    it('shows the empty state with a link to the docs search', async () => {
      fetchStub.resolves(new Response('', { status: 500 }));
      runGenerativeSummary('foo & bar', results);
      await new Promise((r) => { setTimeout(r, 20); });

      const box = results.querySelector('.doc-search-ai-summary');
      expect(box.dataset.state).to.equal('empty');
      const link = box.querySelector('.doc-search-ai-doc-search-link');
      expect(link.getAttribute('href')).to.equal('/docs/?q=foo%20%26%20bar');
      expect(link.textContent).to.include('foo & bar');
    });

    it('replaces the previous summary and aborts its request', () => {
      fetchStub.returns(new Promise(() => {}));
      runGenerativeSummary('first question', results);
      const first = results.summaryController;
      runGenerativeSummary('second question', results);
      expect(first.signal.aborted).to.equal(true);
      expect(results.querySelectorAll('.doc-search-ai-summary')).to.have.length(1);
    });
  });
});
