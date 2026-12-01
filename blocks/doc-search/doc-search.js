import { createOptimizedPicture } from '../../scripts/aem.js';
import { fetchContentAISearch } from '../../scripts/search-api.js';
import createTag from '../../utils/tag.js';

const CURSOR_BLINK = 580; // in milliseconds

/**
 * Debounces a function by given delay.
 * @param {Function} func - Function to debounce.
 * @param {number} delay - Delay (in milliseconds).
 * @returns {Function} Debounced function.
 */
function debounce(func, delay = 300) {
  let timeout;
  return (...args) => {
    clearTimeout(timeout); // clear previous timer
    timeout = setTimeout(() => func(...args), delay); // start new timer
  };
}

/**
 * Generates a random index within a specified range, avoiding the previous index.
 * @param {number} prevIndex - Previous index (to avoid repeating).
 * @param {number} range - Upper limit of range.
 * @returns {number} New random index within range NOT equal to prevIndex.
 */
function generateIndex(prevIndex, range) {
  let newIndex;
  do {
    newIndex = Math.floor(Math.random() * range);
  } while (newIndex === prevIndex); // repeat if new index matches previous index
  return newIndex;
}

/**
 * Builds search icon SVG.
 * @returns {SVGElement} SVG search icon.
 */
function buildSearchIcon() {
  // helper to create elements using the svg namespace
  const createNS = (tag) => document.createElementNS('http://www.w3.org/2000/svg', tag);
  const svg = createNS('svg');
  ['width', 'height'].forEach((attr) => svg.setAttribute(attr, '24'));
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = createNS('path');
  path.setAttribute('d', `M14 2A8 8 0 0 0 7.4 14.5L2.4 19.4a1.5 1.5 0 0 0 2.1 2.1L9.5 
    16.6A8 8 0 1 0 14 2Zm0 14.1A6.1 6.1 0 1 1 20.1 10 6.1 6.1 0 0 1 14 16.1Z`);
  svg.appendChild(path);
  return svg;
}

/**
 * Highlights search terms within text content of specified elements.
 * @param {Array} terms - Array of terms to highlight.
 * @param {Array} elements - Array of elements to highlight within.
 */
function highlightTerms(terms, els) {
  els.forEach((el) => {
    const matches = [];
    const text = el.textContent;
    // find all matching terms and store their offsets
    terms.forEach((term) => {
      const offset = text.toLowerCase().indexOf(term);
      if (offset >= 0) matches.push({ offset, term });
    });
    // sort matches by offset to ensure proper highlighting order
    matches.sort((a, b) => a.offset - b.offset);
    let highlighted = '';
    // if no matches are found, nothing to highlight
    if (!matches.length) highlighted = text;
    else {
      highlighted = text.slice(0, matches[0].offset);
      matches.forEach((match, i) => {
        highlighted += `<mark class="side-nav-search-highlight">${text.slice(match.offset, match.offset + match.term.length)}</mark>`;
        // add highlighted text between current and next match
        if (matches.length - 1 === i) {
          highlighted += text.slice(match.offset + match.term.length);
        } else {
          highlighted += text.slice(match.offset + match.term.length, matches[i + 1].offset);
        }
      });
      el.innerHTML = highlighted;
    }
  });
}

function loadSearch(input, resultsContainer) {
  let searchTerm;
  if (/[?&]q=/.test(window.location.search)) {
    const searchParams = new URLSearchParams(window.location.search);
    searchTerm = searchParams.get('q');
  }

  if (searchTerm) {
    input.value = searchTerm;
    // eslint-disable-next-line no-use-before-define
    searchQuery(searchTerm, resultsContainer, false);
  }
}

/**
 * Builds a search result element.
 * @param {Object} match - Matching document object.
 * @param {Array} terms - Array of search terms to highlight.
 * @returns {HTMLAnchorElement} Result card link.
 */
function buildResult(match, terms) {
  const result = createTag('a', { href: match.path });

  // write title and description
  const truncate = (text, maxLength = 150) => {
    if (!text) return '';
    return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
  };

  const title = createTag('p', {}, truncate(match.title));
  const desc = createTag('p', {}, truncate(match.description));
  highlightTerms(terms, [title, desc]);

  const image = createOptimizedPicture(match.image, null, false, [{ width: '750' }]);
  result.classList.add('article-card');
  const cardImage = createTag('div', { class: 'article-card-image' }, image);
  const cardBody = createTag('div', { class: 'article-card-body' });
  const span = createTag('span', { class: 'link-highlight-colorful-effect-2' }, title.innerHTML);
  const h3 = createTag('h3', {}, span);
  const p = createTag('p', {}, desc);
  cardBody.append(h3, p);
  result.append(cardImage, cardBody);
  return result;
}

/**
 * Displays "no results" message.
 * @param {HTMLElement} container - Results container.
 */
function displayNoResults(container) {
  container.querySelector('.doc-search-no-result').setAttribute('aria-hidden', false);
  container.closest('aside')?.classList.remove('expand');
}

/**
 * Displays a list of matched search results in the container.
 * @param {Array} matches - Array of matching document objects.
 * @param {Array} terms - Array of search terms to highlight.
 * @param {HTMLElement} container - Results container.
 */
function displayResults(matches, terms, container) {
  // reset display
  container.setAttribute('aria-hidden', false);
  container.querySelector('.doc-search-no-result').setAttribute('aria-hidden', true);
  if (!matches.length) {
    displayNoResults(container);
    return;
  }

  matches.forEach((match) => container.append(buildResult(match, terms)));
  container.classList.add('open');
  container.closest('aside').classList.add('expand');
}

/**
 * Hides the search results container.
 * @param {HTMLElement} container - Results container.
 */
function hideResults(container) {
  // ignore responses of pending searches and stop a running AI summary
  container.dataset.searchSeq = Number(container.dataset.searchSeq || 0) + 1;
  container.summaryController?.abort();
  container.querySelector('.doc-search-ai-summary')?.remove();
  container.setAttribute('aria-hidden', true);
  container.classList.remove('open');
  const aside = container.closest('aside');
  if (aside) aside.classList.remove('expand');
}

/**
 * Searches Content AI for the query and displays the results.
 * The homepage shows a streamed AI summary instead (loaded on first use).
 * @param {string} search - Search query entered by user.
 * @param {HTMLElement} results - Results container.
 * @param {boolean} isHomepage - Whether the block is a homepage variant.
 */
async function searchQuery(search, results, isHomepage) {
  if (!search.trim()) {
    hideResults(results);
    return;
  }
  const seq = Number(results.dataset.searchSeq || 0) + 1;
  results.dataset.searchSeq = seq;
  if (isHomepage) {
    const { default: runGenerativeSummary } = await import('./gensummary.js');
    // results were hidden or a newer query started while the module loaded
    if (Number(results.dataset.searchSeq) !== seq) return;
    runGenerativeSummary(search.trim(), results);
    return;
  }
  const { items, terms } = await fetchContentAISearch(search);
  if (Number(results.dataset.searchSeq) !== seq) return;

  // clear previous results
  results.querySelectorAll('.article-card').forEach((r) => r.remove());
  displayResults(items, terms, results);
}

/**
 * Checks if input's placeholder animation is active.
 * @param {HTMLInputElement} input - Input element to check.
 * @returns {boolean} Returns `true` if animation is active, otherwise `false`.
 */
function isRotating(input) {
  return input.dataset.rotate === 'true';
}

/**
 * Force stops an animation by clearing provided interval and resetting input's placeholder.
 * @param {HTMLInputElement} input - Input element to reset.
 * @param {number} interval - Interval to clear (if applicable).
 */
function forceStop(input) {
  if (input.dataset.interval) {
    const interval = parseInt(input.dataset.interval, 10);
    clearInterval(interval);
    input.removeAttribute('data-interval');
  }
}

/**
 * Manages animation interval, ensuring it stops if animation state changes.
 * @param {HTMLInputElement} input - Input element associated with animation.
 * @param {number} delay - Delay (in milliseconds) between animation steps.
 * @param {Function} cb - Callback function to execute for each animation step.
 */
function manageInterval(input, delay, cb) {
  forceStop(input);
  // create an interval to perform the animation
  const interval = setInterval(() => {
    if (!isRotating(input)) {
      forceStop(input);
      return;
    }
    cb(interval); // execute current animation step
  }, delay); // time between animation steps
  input.dataset.interval = interval;
}

/**
 * Fades out the results container.
 * @param {HTMLElement} results - Results container.
 */
function fadeOut(results) {
  results.classList.add('fade-out');
  const seq = results.dataset.searchSeq;
  // wait for .fade-out animation to complete, then remove
  setTimeout(() => {
    results.classList.remove('fade-out');
    // keep results of a search started during the fade
    if (results.dataset.searchSeq === seq) hideResults(results);
  }, CURSOR_BLINK); // match timing set in .fade-out
}

/**
 * Simulates blinking cursor in placeholder of an input element.
 * @param {HTMLInputElement} input - Input element.
 * @param {Function} cb - Callback function to execute after blinking finishes.
 * @param {number} maxBlinks - Number of blinks to perform.
 */
function blink(input, cb, maxBlinks = 5) {
  let blinks = 0;
  manageInterval(input, CURSOR_BLINK, () => {
    input.placeholder = blinks % 2
      ? `${input.placeholder.slice(0, input.placeholder.length - 1)}`
      : `${input.placeholder}|`;
    blinks += 1;
    if (blinks >= maxBlinks) {
      forceStop(input); // stop blinking
      cb();
    }
  });
}

/**
 * Simulates typing placeholder then triggers a blinking cursor.
 * @param {string} placeholder - Text to simulate typing into input's placeholder.
 * @param {HTMLInputElement} input - Input element where placeholder will be updated.
 * @param {Function} cb - Callback function to execute after typing and pause finish.
 */
function type(placeholder, input, cb) {
  let i = 0;
  manageInterval(input, 40, () => {
    // add one character at a time to placeholder
    input.placeholder = placeholder.slice(0, i + 1);
    i += 1;
    if (i >= placeholder.length) { // check if full placeholder is displayed
      forceStop(input); // stop typing
      // scale delay based on placeholder length
      const delay = Math.ceil((placeholder.length * 200) / CURSOR_BLINK);
      blink(input, cb, delay); // trigger blink
    }
  });
}

/**
 * Simulates backspacing placeholder then triggers a blinking cursor.
 * @param {HTMLInputElement} input - Input element where placeholder will be updated.
 * @param {Function} cb - Callback function to execute after backspacing and blinking effect finish.
 */
function backspace(input, cb) {
  let i = input.placeholder.length;
  manageInterval(input, 20, () => {
    // remove one character at a time from placeholder
    input.placeholder = input.placeholder.slice(0, i - 1);
    i -= 1;
    if (i <= 0) { // check if placeholder has been removed
      forceStop(input); // stop backspacing
      blink(input, cb); // trigger blink
    }
  });
}

/**
 * Rotates through placeholder options for an input element.
 * @param {number} currIndex - Current index of placeholder in placeholders array.
 * @param {HTMLInputElement} input - Input element where placeholder will be updated.
 * @param {Array} placeholders - Array of placeholders to cycle through.
 */
function rotatePlaceholder(currIndex, input, placeholders) {
  if (!isRotating(input)) {
    forceStop(input);
    return;
  }
  const ph = placeholders[currIndex];
  type(ph, input, () => { // simulate typing
    if (!isRotating(input)) {
      forceStop(input);
      return;
    }
    backspace(input, () => { // simulate backspacing
      if (!isRotating(input)) {
        forceStop(input);
        return;
      }
      // generate next placeholder index randomly (without immediate repetition)
      const nextIndex = generateIndex(currIndex, placeholders.length);
      rotatePlaceholder(nextIndex, input, placeholders); // recursive call to loop
    });
  });
}

/**
 * Finds last visible link within results container.
 * @param {HTMLElement} results - Results container.
 * @returns {HTMLAnchorElement|null} Last visible link if exists, otherwise null.
 */
function findResultLink(results) {
  const links = results.querySelectorAll('a[href]');
  const result = links[links.length - 1];
  // only return link if visible to user
  return result?.offsetParent ? result : null;
}

export default async function decorate(block) {
  const placeholders = [...block.querySelectorAll('li')].map((li) => li.textContent);
  const isHomepage = block.classList.contains('homepage');
  // clear config
  const row = block.firstElementChild;
  row.innerHTML = '';

  // build search bar
  const form = createTag('form');
  const search = createTag('input', {
    type: 'search',
    'aria-label': 'Search',
    placeholder: 'Search the documentation',
    name: 'search',
  });

  const clear = createTag('button', { type: 'reset' }, '✕');
  const icon = buildSearchIcon();
  form.append(icon, search, clear);
  row.append(form);

  // build results container
  let results;
  if (isHomepage) {
    results = createTag('ul', { class: 'doc-search-results', 'aria-hidden': true });
    row.append(results);
  } else {
    const { resultsContainerClass } = block.dataset;
    results = document.querySelector(`.${resultsContainerClass}`);
    // the homepage AI summary shows its own empty state
    const noResults = createTag(
      'li',
      { class: 'doc-search-no-result', 'aria-hidden': true },
      'We didn\'t find a good match. <a href="/docs/">Visit our documentation page</a> for more.',
    );
    results.append(noResults);
  }
  // add functionality to search bar
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (isHomepage) {
      searchQuery(search.value, results, isHomepage);
      return;
    }
    // on form submit, send user to most relevant result
    const link = findResultLink(results);
    if (link) {
      link.focus();
      setTimeout(() => {
        window.location.href = link.href;
      }, 65);
    }
  });
  clear.addEventListener('click', () => {
    search.focus();
    fadeOut(results);
  });
  search.addEventListener('focus', () => {
    search.dataset.rotate = false;
    forceStop(search);
    search.placeholder = 'Search the documentation';
  });
  search.addEventListener('blur', () => {
    if (search.value === '' && isHomepage) {
      setTimeout(() => {
        search.dataset.rotate = true;
        rotatePlaceholder(generateIndex(-1, placeholders.length), search, placeholders);
      }, 1200);
    }
  });
  search.addEventListener('keyup', (e) => {
    const { key } = e;
    if (key === 'ArrowDown') {
      const link = findResultLink(results);
      if (link) link.focus();
    }
  });

  // observer block to trigger animation and enable search
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) {
      observer.disconnect();
      if (isHomepage) {
        // start placeholder rotation
        search.dataset.rotate = true;
        setTimeout(() => {
          rotatePlaceholder(generateIndex(-1, placeholders.length), search, placeholders);
        }, 600);
      }
      // enable search while typing (the homepage summary runs on submit)
      search.addEventListener('input', debounce(() => {
        if (!isHomepage || !search.value.trim()) searchQuery(search.value, results, isHomepage);
      }, 200));
      if (!isHomepage) loadSearch(search, results);
    }
  });
  observer.observe(block);
}
