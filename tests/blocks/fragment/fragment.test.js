/* eslint-disable no-unused-expressions */
/* global describe it */

import { readFile } from '@web/test-runner-commands';
import { expect } from '@esm-bundle/chai';
import setFragment from '../../../blocks/fragment/fragment.js';
import { prefetchFragment } from '../../../scripts/scripts.js';

const mock = await readFile({ path: './fragment.mock.html' });
document.body.innerHTML = mock;

describe('Fragment loading', async () => {
  it('fragment is loaded', async () => {
    const fragment = document.querySelector('.fragment');
    await setFragment(fragment);
    const heading = document.querySelector('.h1-from-fragment');
    expect(heading).to.exist;
  });

  it('fragment is not loaded', async () => {
    const el = document.querySelector('.fragment.nope');
    await setFragment(el);
    const a = document.querySelector('.nope a');
    // fragment not found, not replaced
    expect(a).to.exist;
  });
});

describe('Fragment prefetch', () => {
  it('deduplicates fetches for the same path', async () => {
    const first = prefetchFragment('/tests/scripts/block.mock');
    const second = prefetchFragment('/tests/scripts/block.mock');
    expect(first).to.equal(second);
    expect(await first).to.contain('h1-from-fragment');
  });

  it('evicts failed fetches so retries refetch', async () => {
    const first = prefetchFragment('/tests/scripts/nope.mock');
    expect(await first).to.be.null;
    const second = prefetchFragment('/tests/scripts/nope.mock');
    expect(second).to.not.equal(first);
    expect(await second).to.be.null;
  });

  it('ignores non-local paths', () => {
    expect(prefetchFragment('//example.com/nav')).to.be.null;
    expect(prefetchFragment('https://example.com/nav')).to.be.null;
    expect(prefetchFragment('')).to.be.null;
  });
});
