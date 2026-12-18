import {
  sampleRUM,
  buildBlock,
  loadHeader,
  loadFooter,
  toClassName,
  toCamelCase,
  decorateBlocks,
  decorateSections,
  loadBlock,
  loadSection,
  loadSections,
  waitForFirstImage,
  loadCSS,
  loadScript,
  getMetadata,
  decorateBlock,
  createOptimizedPicture,
  readBlockConfig,
} from './aem.js';
import PluginsRegistry from './plugins.js';
import TemplatesRegistry from './templates.js';
import {
  addInViewAnimationToSingleElement,
  addInViewAnimationToMultipleElements,
  restoreCrossSiteLinks,
} from '../utils/helpers.js';

// Constants here
const AUDIENCES = {
  mobile: () => window.innerWidth < 600,
  desktop: () => window.innerWidth >= 600,
  // define your custom audiences here as needed
};

/**
 * Gets all the metadata elements that are in the given scope.
 * @param {String} scope The scope/prefix for the metadata
 * @returns an array of HTMLElement nodes that match the given scope
 */
function getAllMetadata(scope) {
  return [...document.head.querySelectorAll(`meta[property^="${scope}:"],meta[name^="${scope}-"]`)]
    .reduce((res, meta) => {
      const id = toClassName(meta.name
        ? meta.name.substring(scope.length + 1)
        : meta.getAttribute('property').split(':')[1]);
      res[id] = meta.getAttribute('content');
      return res;
    }, {});
}

const ICONS_CACHE = {};
/**
 * Replace icons with inline SVG and prefix with codeBasePath.
 * Ported from lib-franklin.js: aem.js renders icons as <img> tags instead of an
 * inline sprite, which would require reworking icon CSS site-wide, so the sprite
 * behavior is kept here as website-local code.
 * @param {Element} [element] Element containing icons
 */
async function decorateIcons(element) {
  // Prepare the inline sprite
  let svgSprite = document.getElementById('franklin-svg-sprite');
  if (!svgSprite) {
    const div = document.createElement('div');
    div.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" id="franklin-svg-sprite" style="display: none"></svg>';
    svgSprite = div.firstElementChild;
    document.body.append(div.firstElementChild);
  }

  // Download all new icons
  const icons = [...element.querySelectorAll('span.icon')];
  await Promise.all(
    icons.map(async (span) => {
      const iconName = Array.from(span.classList)
        .find((c) => c.startsWith('icon-'))
        .substring(5);
      if (!ICONS_CACHE[iconName]) {
        ICONS_CACHE[iconName] = true;
        try {
          const response = await fetch(
            `${window.hlx.codeBasePath}/icons/${iconName}.svg`,
          );
          if (!response.ok) {
            ICONS_CACHE[iconName] = false;
            return;
          }
          // Styled icons don't play nice with the sprite approach because of shadow dom isolation
          const svg = await response.text();
          if (svg.match(/(<style | class=)/)) {
            ICONS_CACHE[iconName] = { styled: true, html: svg };
          } else {
            ICONS_CACHE[iconName] = {
              html: svg
                .replace('<svg', `<symbol id="icons-sprite-${iconName}"`)
                .replace(/ width=".*?"/, '')
                .replace(/ height=".*?"/, '')
                .replace('</svg>', '</symbol>'),
            };
          }
        } catch (error) {
          ICONS_CACHE[iconName] = false;
          // eslint-disable-next-line no-console
          console.error(error);
        }
      }
    }),
  );

  const symbols = Object.keys(ICONS_CACHE)
    .filter((k) => !svgSprite.querySelector(`#icons-sprite-${k}`))
    .map((k) => ICONS_CACHE[k])
    .filter((v) => !v.styled)
    .map((v) => v.html)
    .join('\n');
  svgSprite.innerHTML += symbols;

  icons.forEach((span) => {
    const iconName = Array.from(span.classList)
      .find((c) => c.startsWith('icon-'))
      .substring(5);
    const parent = span.firstElementChild?.tagName === 'A' ? span.firstElementChild : span;
    // Styled icons need to be inlined as-is, while unstyled ones can leverage the sprite
    if (ICONS_CACHE[iconName].styled) {
      parent.innerHTML = ICONS_CACHE[iconName].html;
    } else {
      parent.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg"><use href="#icons-sprite-${iconName}"/></svg>`;
    }
  });
}

/**
 * Applies "Section Metadata" block config (style classes, arbitrary dataset
 * attributes) to each section, then removes the metadata block from the DOM.
 * Ported from lib-franklin.js's decorateSections.
 * @param {Element} main The container element
 */
export function decorateSectionMetadata(main) {
  main.querySelectorAll(':scope > div.section').forEach((section) => {
    const sectionMeta = section.querySelector('div.section-metadata');
    if (sectionMeta) {
      const meta = readBlockConfig(sectionMeta);
      Object.keys(meta).forEach((key) => {
        if (key === 'style') {
          const styles = meta.style
            .split(',')
            .map((style) => toClassName(style.trim()));
          styles.forEach((style) => section.classList.add(style));
        } else {
          section.dataset[toCamelCase(key)] = meta[key];
        }
      });
      sectionMeta.parentNode.remove();
    }
  });
}

// Execution context passed to plugins — includes site-local functions
// (getAllMetadata, decorateIcons) alongside the aem.js core helpers.
const executionContext = {
  createOptimizedPicture,
  getAllMetadata,
  getMetadata,
  decorateBlock,
  decorateIcons,
  loadBlock,
  loadCSS,
  loadScript,
  sampleRUM,
  toCamelCase,
  toClassName,
};

window.hlx.plugins = new PluginsRegistry(executionContext);
window.hlx.templates = new TemplatesRegistry();

window.hlx.plugins.add('performance', {
  condition: () => window.name.includes('performance'),
  load: 'eager',
  url: '/plugins/performance.js',
});

window.hlx.plugins.add('experimentation', {
  condition: () => getMetadata('experiment')
    || Object.keys(getAllMetadata('campaign')).length
    || Object.keys(getAllMetadata('audience')).length,
  options: { audiences: AUDIENCES },
  load: 'eager',
  url: '/plugins/experimentation/src/index.js',
});

window.hlx.plugins.add('time-decorator', {
  load: 'lazy',
  url: '/plugins/time-decorator.js',
});

// -------------  Custom functions ------------- //

const THEME_STORAGE_KEY = 'aem-theme-preference';
const THEME_VALUES = ['system', 'light', 'dark'];

export function getStoredTheme() {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored && THEME_VALUES.includes(stored)) {
      return stored;
    }
  } catch (e) {
    // localStorage not available
  }
  return 'system';
}

export function storeTheme(theme) {
  try {
    if (theme === 'system') {
      localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  } catch (e) {
    // localStorage not available
  }
}

export function resolveTheme(theme) {
  if (theme === 'system') {
    const prefersDark = window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false;
    return prefersDark ? 'dark' : 'light';
  }
  return theme;
}

export function applyTheme(theme) {
  const resolved = resolveTheme(theme);
  document.documentElement.setAttribute('data-theme', resolved);
}

/* set language in html tag for improving SEO accessibility */
export function setLanguageForAccessibility(lang = 'en') {
  document.documentElement.lang = lang;
}

/**
 * Helper function to create DOM elements
 * @param {string} tag DOM element to be created
 * @param {array} attributes attributes to be added
 */
export function createTag(tag, attributes, html) {
  const el = document.createElement(tag);
  if (html) {
    if (html instanceof HTMLElement || html instanceof SVGElement) {
      el.append(html);
    } else {
      el.insertAdjacentHTML('beforeend', html);
    }
  }
  if (attributes) {
    Object.entries(attributes).forEach(([key, val]) => {
      el.setAttribute(key, val);
    });
  }
  return el;
}

/**
 * Adds one or more URLs to the dependencies for publishing.
 * @param {string|[string]} url The URL(s) to add as dependencies
 */
export function addPublishDependencies(url) {
  const urls = Array.isArray(url) ? url : [url];
  window.hlx = window.hlx || {};
  if (window.hlx.dependencies && Array.isArray(window.hlx.dependencies)) {
    window.hlx.dependencies = window.hlx.dependencies.concat(urls);
  } else {
    window.hlx.dependencies = urls;
  }
}

/**
 * Adds the favicon.
 * @param {string} href The favicon URL
 */
export function addFavIcon(href) {
  const link = document.createElement('link');
  link.rel = 'icon';
  link.type = 'image/png';
  link.href = href;
  const existingLink = document.querySelector('head link[rel="icon"]');
  if (existingLink) {
    existingLink.parentElement.replaceChild(link, existingLink);
  } else {
    document.getElementsByTagName('head')[0].appendChild(link);
  }
}

export function customDecorateButtons(block = document) {
  const noButtonBlocks = ['cards', 'pagination', 'card-list'];
  block.querySelectorAll(':scope a').forEach((a) => {
    a.title = a.title || a.textContent;
    const $block = a.closest('div.section > div > div');
    let blockName;
    if ($block) {
      blockName = $block.className;
    }
    if (!noButtonBlocks.includes(blockName) && a.href !== a.textContent) {
      const up = a.parentElement;
      const twoup = a.parentElement.parentElement;
      if (!a.querySelector('img')) {
        if (
          up.childNodes.length === 1
          && (up.tagName === 'P' || up.tagName === 'DIV')
        ) {
          a.className = 'button primary';
          up.classList.add('button-container');
        }
        if (
          up.childNodes.length === 1
          && up.tagName === 'STRONG'
          && twoup.childNodes.length === 1
          && twoup.tagName === 'P'
        ) {
          a.className = 'button primary';
          twoup.classList.add('button-container');
        }
        if (
          up.childNodes.length === 1
          && up.tagName === 'EM'
          && twoup.childNodes.length === 1
          && twoup.tagName === 'P'
        ) {
          a.className = 'button secondary';
          twoup.classList.add('button-container');
        }
      }
    }
  });
}

export function addAnchorLink(elem) {
  const link = document.createElement('a');
  link.setAttribute('href', `#${elem.id || ''}`);
  link.setAttribute('title', `Copy link to "${elem.textContent}" to clipboard`);
  link.classList.add('anchor-link');
  link.addEventListener('click', (e) => {
    e.preventDefault();
    navigator.clipboard.writeText(link.href);
    window.location.href = link.href;
    e.target.classList.add('anchor-link-copied');
    setTimeout(() => e.target.classList.remove('anchor-link-copied'), 1000);
  });
  link.innerHTML = elem.innerHTML;
  elem.innerHTML = '';
  elem.append(link);
}

export function decorateHeadings(main) {
  if (!document.body.classList.contains('docs-template')) return;
  main.querySelectorAll('h2, h3, h4, h5, h6').forEach((h) => {
    addAnchorLink(h);
  });
}

export function addMessageBoxOnGuideTemplate(main) {
  const messageBox = createTag('div', { class: 'message-box' }, 'Link copied!');
  main.append(messageBox);
}

export function addHeadingAnchorLink(elem) {
  const link = document.createElement('a');
  link.setAttribute('href', `#${elem.id || ''}`);
  link.setAttribute('title', `Copy link to "${elem.textContent}" to clipboard`);
  // hover highlight on title
  if (elem.tagName === 'H2') {
    link.classList.add('anchor-link', 'link-highlight-colorful-effect');
  } else {
    link.classList.add('anchor-link', 'link-highlight-colorful-effect-2');
  }
  link.addEventListener('click', (e) => {
    e.preventDefault();
    navigator.clipboard.writeText(link.href);
    window.location.href = link.href;
    const messageBox = document.querySelector('.message-box');
    if (messageBox) {
      messageBox.classList.add('active', 'fill');
      setTimeout(() => {
        messageBox.classList.remove('active');
        setTimeout(() => {
          messageBox.classList.remove('fill');
        }, 300);
      }, 1000);
    }

    e.target.classList.add('anchor-link-copied');
    setTimeout(() => {
      e.target.classList.remove('anchor-link-copied');
    }, 1000);
  });
  link.innerHTML = elem.innerHTML;
  elem.innerHTML = '';
  elem.append(link);
}

export function decorateGuideTemplateHeadings(main) {
  const contentSections = main.querySelectorAll(
    '.default-content-wrapper',
  );
  if (!contentSections) return;
  contentSections.forEach((section) => {
    section.querySelectorAll('h2, h3, h4, h5, h6').forEach((h) => {
      addHeadingAnchorLink(h);
    });
  });
}

export function decorateGuideTemplateHero(main) {
  if (main.classList.contains('without-full-width-hero'));
  const firstImageInContentArea = main.querySelector(
    '.section.content .default-content-wrapper img',
  );
  if (firstImageInContentArea) firstImageInContentArea.classList.add('doc-detail-hero-image');
}

export function decorateGuideTemplateLinks(main) {
  // Links on a different aem.live/aem.page domain are made relative to current domain.
  // Restore for block collection and sidekick library links.
  restoreCrossSiteLinks(main);
}

function animateTitleSection(section) {
  const animationConfig = {
    staggerTime: 0.3,
    items: [
      {
        selector: '.icon-eyebrow',
        animatedClass: 'slide-reveal-up',
      },
      {
        selector: '.main-headline',
        animatedClass: 'slide-reveal-up',
      },
    ],
  };
  const trigger = section.querySelector('.default-content-wrapper');

  const image = trigger.querySelector('picture');
  if (image) {
    // addInViewAnimationToSingleElement(image, 'item-fade-in');

    // udpated logic
    const imageParent = image.parentElement;
    imageParent.classList.add('default-content-image-wrapper');
    addInViewAnimationToSingleElement(imageParent, 'fade-in');
    animationConfig.items.unshift({
      selector: '.default-content-image-wrapper',
      animatedClass: 'fade-in',
    });
  }
  addInViewAnimationToMultipleElements(
    animationConfig.items,
    trigger,
    animationConfig.staggerTime,
  );
}

export function decorateTitleSection(main) {
  const titleSections = main.querySelectorAll('.title-section');
  if (!titleSections) return;
  titleSections.forEach((section) => {
    const elements = section.querySelectorAll('h1,h2,h3,h4,h5,h6');
    if (!elements || elements.length < 2) return;
    const eyebrow = elements[0];
    const headline = elements[1];
    if (eyebrow) {
      eyebrow.classList.add('icon-eyebrow');
    }
    if (headline) {
      headline.classList.add('main-headline');
    }
    animateTitleSection(section);
  });
}

// based on decorateTemplateAndTheme in lib-franklin.js
export function customDecorateTemplateAndTheme() {
  const addClasses = (element, classes) => {
    classes.split(',').forEach((c) => {
      element.classList.add(toClassName(c.trim()));
    });
  };
  applyTheme(getStoredTheme());
  const template = getMetadata('template');
  if (template) addClasses(document.body, `${template.toLowerCase()}-template`);
  const theme = getMetadata('theme');
  if (theme) addClasses(document.body, `${theme.toLowerCase()}-theme`);
}

export function addCopyButtonsToCodeBlocks() {
  const codeBlocks = document.querySelectorAll('pre code');
  codeBlocks.forEach((codeBlock) => {
    const pre = codeBlock.parentElement;
    if (pre.querySelector('.code-copy-button')) return; // Already has button

    // Create wrapper for positioning
    if (!pre.classList.contains('code-block-wrapper')) {
      pre.classList.add('code-block-wrapper');
    }

    // Create copy button
    const copyButton = createTag('button', {
      class: 'code-copy-button',
      type: 'button',
      'aria-label': 'Copy code to clipboard',
      title: 'Copy code',
    }, `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M4 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 1a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1H4z"/>
      <path d="M2 6V2h4v1H2.5v3H2z"/>
    </svg>`);

    // Add click handler
    copyButton.addEventListener('click', async () => {
      const code = codeBlock.textContent;
      try {
        await navigator.clipboard.writeText(code);
        copyButton.classList.add('copied');
        copyButton.setAttribute('aria-label', 'Code copied!');
        copyButton.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M13.854 3.646a.5.5 0 0 1 0 .708l-7 7a.5.5 0 0 1-.708 0l-3.5-3.5a.5.5 0 1 1 .708-.708L6.5 10.293l6.646-6.647a.5.5 0 0 1 .708 0z"/>
        </svg>`;

        setTimeout(() => {
          copyButton.classList.remove('copied');
          copyButton.setAttribute('aria-label', 'Copy code to clipboard');
          copyButton.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M4 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 1a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1H4z"/>
            <path d="M2 6V2h4v1H2.5v3H2z"/>
          </svg>`;
        }, 2000);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('Failed to copy code:', err);
      }
    });

    // Add keyboard support
    copyButton.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        copyButton.click();
      }
    });

    pre.appendChild(copyButton);
  });
}

async function loadHighlightLibrary() {
  const highlightCSS = createTag('link', {
    rel: 'stylesheet',
    href: '/libs/highlight/atom-one-dark.min.css',
  });
  document.head.append(highlightCSS);

  await loadScript('/libs/highlight/highlight.min.js');
  const initScript = createTag('script', {}, 'hljs.highlightAll();');
  document.body.append(initScript);

  // Add copy buttons after highlighting is applied
  setTimeout(() => addCopyButtonsToCodeBlocks(), 100);
}

export async function decorateGuideTemplateCodeBlock() {
  const firstCodeBlock = document.querySelector('pre code');
  if (!firstCodeBlock) return;

  const intersectionObserver = new IntersectionObserver(
    (entries, observer) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          observer.unobserve(entry.target);
          loadHighlightLibrary();
        }
      });
    },
    {
      root: null,
      rootMargin: '200px', // Adjust rootMargin as needed to trigger intersection at the desired position before the codeblock becomes visible
      threshold: 0,
    },
  );

  // when first codeblock is coming into view, load highlight.js for page
  intersectionObserver.observe(firstCodeBlock);
}

export function decorateGuideTemplate(main) {
  if (!document.body.classList.contains('guides-template') || !main) return;
  addMessageBoxOnGuideTemplate(main);
  decorateGuideTemplateHeadings(main);
  decorateGuideTemplateHero(main);
  decorateGuideTemplateLinks(main);
}

export function decoratesSkillTemplate(main) {
  if (!document.body.classList.contains('skills-template') || !main) return;
  decorateGuideTemplateHeadings(main);
  decorateGuideTemplateHero(main);
  decorateGuideTemplateLinks(main);
}

/**
 * Clean up variant classes
 * Ex: marquee--small--contained- -> marquee small contained
 * @param {HTMLElement} parent
 */
export function cleanVariations(parent) {
  const variantBlocks = parent.querySelectorAll('[class$="-"]');
  return Array.from(variantBlocks).map((variant) => {
    const { className } = variant;
    const classNameClipped = className.slice(0, -1);
    variant.classList.remove(className);
    const classNames = classNameClipped.split('--');
    variant.classList.add(...classNames);
    return variant;
  });
}

function buildEmbeds(main) {
  const embeds = [
    ...main.querySelectorAll(
      'a[href^="https://www.youtube.com"], a[href^="https://gist.github.com"]',
    ),
  ].filter((embed) => !embed.closest('.event-list') && !embed.closest('.embed'));
  embeds.forEach((embed) => {
    embed.replaceWith(buildBlock('embed', embed.outerHTML));
  });
}

function buildCodeBlocks(main) {
  const blobLinks = [
    ...main.querySelectorAll('a[href^="https://github.com/"]'),
  ].filter((a) => /^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[^/]+\/.+/.test(a.href));
  blobLinks.forEach((a) => {
    const p = a.parentElement;
    if (!p || p.tagName !== 'P') return;
    // only paragraphs in default content, i.e. directly inside a section-level
    // div (which may carry section-metadata classes): anywhere deeper is an
    // authored block cell or li/blockquote, where a synthetic block would be
    // wrong or never decorated
    if (!p.parentElement || p.parentElement.tagName !== 'DIV') return;
    if (p.parentElement.parentElement !== main) return;
    if (p.childElementCount !== 1) return;
    if (p.textContent.trim() !== a.textContent.trim()) return;
    try {
      if (new URL(a.href).href !== new URL(a.textContent.trim(), window.location.href).href) return;
    } catch (error) {
      return;
    }
    p.replaceWith(buildBlock('github-code', a.outerHTML));
  });
}

function hasGuideTemplateHero() {
  return !!document.querySelector('.guides-template .section.heading');
}

function decorateMainHeroClass(main) {
  main.classList.add(hasGuideTemplateHero() ? 'has-full-width-hero' : 'without-full-width-hero');
}

function updateGuideTemplateStyleBasedOnHero() {
  if (hasGuideTemplateHero()) {
    const cardListBlocks = document.querySelectorAll('.block.card-list');
    // make card list in main category page has '.image-card-listing' class
    cardListBlocks.forEach((block) => block.classList.add('image-card-listing'));
  }
}

function addBlockLevelInViewAnimation(main) {
  const observerOptions = {
    threshold: 0.2, // add `.in-view` class when is 20% in view
    // rootMargin: '-10px 0px -10px 0px',
  };

  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add('in-view');
        observer.unobserve(entry.target);
      }
    });
  }, observerOptions);

  // support block level animation as well
  const inviewTriggerClassList = '.fade-up, .fade-in, .fade-left, .fade-right';
  const sections = Array.from(main.querySelectorAll(inviewTriggerClassList));
  sections.forEach((section) => {
    observer.observe(section);
  });
}

function decorateBreadcrumb(main) {
  if (!document.body.classList.contains('guides-template') && !document.body.classList.contains('blog-template')) {
    return;
  }

  const existingBC = document.querySelector('.breadcrumb-wrapper');
  if (existingBC) existingBC.remove();

  const wrapper = document.createElement('div');
  wrapper.classList.add('breadcrumb-wrapper');

  const breadcrumb = document.createElement('div');
  breadcrumb.classList.add('breadcrumb');

  const div1 = document.createElement('div');
  const div2 = document.createElement('div');

  div1.append(div2);
  breadcrumb.append(div1);

  wrapper.append(breadcrumb);
  main.prepend(wrapper);

  const isDocumentationLanding = window.location.pathname === '/docs/';
  const blogTemplate = document.body.classList.contains('blog-template');

  const list = createTag('ul');
  const home = createTag('li', {}, '<a href="/home" class="breadcrumb-link-underline-effect">Home</a>');
  list.append(home);

  const template = getMetadata('template');

  if (template === 'blog') {
    const blog = createTag('li', {}, '<a href="/blog" class="breadcrumb-link-underline-effect">Blog</a>');
    list.append(blog);
  } else {
    const docs = createTag('li', {}, '<a href="/docs/" class="breadcrumb-link-underline-effect">Documentation</a>');
    list.append(docs);
  }

  const category = getMetadata('category');
  const title = getMetadata('og:title');
  if (category) {
    const section = createTag(
      'li',
      {},
      `<a href="/docs/#${category.toLowerCase()}" class="breadcrumb-link-underline-effect category">${category}</a>`,
    );
    list.append(section);
  }

  if (template && template !== 'blog') {
    const section = createTag(
      'li',
      {},
      `<a href="/docs/#${template.toLowerCase()}" class="breadcrumb-link-underline-effect category">${template}</a>`,
    );
    list.append(section);
  }

  if (!isDocumentationLanding) {
    const article = createTag('li', {}, `<a href="${window.location.pathname}">${title}</a>`);
    list.append(article);

    if (!blogTemplate) {
      const backBtn = createTag('div', { class: 'guides-back-btn desktop' }, `
          <span class="icon icon-icon-arrow"></span>
          <a href="/docs/" class="link-underline-effect">
              Back
          </a>
      `);
      document.querySelector('.availability-wrapper, .default-content-wrapper').prepend(backBtn);
    }
  }

  // make the last item to be unclickable as already on the page
  const listLinks = list.querySelectorAll('a');
  const lastLinkItem = listLinks[listLinks.length - 1];
  lastLinkItem.classList.remove('breadcrumb-link-underline-effect');
  lastLinkItem.style.cursor = 'default';
  lastLinkItem.addEventListener('click', (e) => e.preventDefault());

  breadcrumb.classList.add('contained');
  if (isDocumentationLanding) {
    breadcrumb.parentElement.classList.add('no-shadow');
  }

  const innerDiv = breadcrumb.querySelector(':scope > div > div');
  innerDiv.append(list);
}

export function loadBreadcrumb(main) {
  const breadcrumbBlock = buildBlock('breadcrumb', '');
  const breadcrumbWrapper = createTag('div');
  breadcrumbWrapper.append(breadcrumbBlock);
  main.insertBefore(breadcrumbWrapper, main.querySelectorAll('.section')[0]);
  decorateBlock(breadcrumbBlock);
  return loadBlock(breadcrumbBlock);
}

export function setUpSideNav(main, aside) {
  const sideNav = buildBlock('side-navigation', '');
  aside.append(sideNav);
  main.insertBefore(aside, main.querySelector('.section.content'));
  updateGuideTemplateStyleBasedOnHero();
  decorateBlock(sideNav);
  return loadBlock(sideNav);
}

function decorateSVGs(main) {
  // get all links that end with .svg
  const svgLinks = main.querySelectorAll('div.default-content-wrapper a[href$=".svg"]');
  Array.from(svgLinks).forEach((svg) => {
    const svgHref = new URL(svg.href).pathname;

    const svgEl = createTag('img', {
      src: svgHref,
      // use the path name as the alt text
      alt: svgHref.split('/').pop().split('.')[0],
      width: '100%',
      // class: 'logo-wall-item-svg',
    });

    svg.replaceWith(svgEl);
  });
}

function buildAuthorBox(main) {
  const div = document.createElement('div');
  const authors = getMetadata('author').split(',').map((author) => author.trim());
  const publicationDate = getMetadata('publication-date');
  const authorImages = authors.map((_, i) => getMetadata(`author${i + 1}-image`));
  const authorBlurbs = authors.map((_, i) => getMetadata(`author${i + 1}-blurb`));

  const authorBoxBlockEl = buildBlock('author-box', authors.map((author, i) => [
    `<img src="${authorImages[i]}" alt="${author}" title="${author}">`,
    `<p>${author}</p>
    <p>${publicationDate}</p>
    <p>${authorBlurbs[i]}</p>`,
  ]));

  div.append(authorBoxBlockEl);
  main.append(div);
}

// --------------- Main functions here ---------------- //

/**
 * Builds all synthetic blocks in a container element.
 * @param {Element} main The container element
 */
export function buildAutoBlocks(main) {
  try {
    if (getMetadata('author') && !main.querySelector('.author-box')) {
      buildAuthorBox(main);
    }
    buildEmbeds(main);
    buildCodeBlocks(main);
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('Auto Blocking failed', error);
  }
}

export function loadFeedData() {
  window.siteindex = window.siteindex || { archive: { data: [] }, loaded: false };
  const offset = 0;

  fetch(`/community-feeds.json?offset=${offset}`)
    .then((response) => response.json())
    .then((responseJson) => {
      window.siteindex.archive.data = responseJson?.youtube?.data;
      window.siteindex.loaded = true;
      const event = new Event('dataset-ready');
      document.dispatchEvent(event);
    })
    .catch((error) => {
      // eslint-disable-next-line no-console
      console.log(`Error loading query index: ${error.message}`);
    });
}

export function loadBlogData() {
  window.blogindex = window.blogindex || { data: [], loaded: false };
  const offset = 0;

  fetch(`/query-index.json?offset=${offset}`)
    .then((response) => response.json())
    .then((responseJson) => {
      window.blogindex.data = responseJson?.data
        ?.filter((entry) => entry.path.startsWith('/blog/'))
        ?.filter((entry) => entry.path !== '/blog/archive') || [];
      window.blogindex.loaded = true;
      const event = new Event('dataset-ready');
      document.dispatchEvent(event);
    })
    .catch((error) => {
      // eslint-disable-next-line no-console
      console.log(`Error loading query index: ${error.message}`);
    });
}

/**
 * Decorates .embed blocks that decorateBlocks' `div.section > div > div` selector
 * misses. buildEmbeds() replaces a bare <a> (not its wrapping <p>), so the block
 * lands one level deeper than a normal top-level block when the link is authored
 * as its own paragraph.
 * @param {Element} main The container element
 */
function decorateEmbeds(main) {
  main.querySelectorAll('.embed').forEach((embed) => {
    if (!embed.dataset.blockStatus) decorateBlock(embed);
  });
}

/**
 * Decorates the main element.
 * @param {Element} main The main element
 */
export function decorateMain(main) {
  buildAutoBlocks(main);
  decorateIcons(main);
  decorateSections(main);
  decorateSectionMetadata(main);
  customDecorateButtons(main);
  decorateHeadings(main);
  decorateGuideTemplate(main);
  decoratesSkillTemplate(main);
  decorateBlocks(main);
  decorateEmbeds(main);
  decorateTitleSection(main);
  decorateSVGs(main);
}

function prepareSideNav(main) {
  const aside = createTag('aside');
  main.insertBefore(aside, main.querySelector('.section.content'));
}

/**
 * Decorates the feature lifecycle badge from lifecycle metadata.
 * Skipped if the page already has an authored feature-lifecycle (or legacy labs/deprecation) block.
 */
async function decorateFeatureLifecycle() {
  const existing = document.querySelector('main .feature-lifecycle, main .labs, main .deprecation');
  if (existing) return;
  const hasMetadata = ['feature-lifecycle', 'labs', 'deprecation']
    .some((name) => getMetadata(name).trim());
  if (!hasMetadata) return;
  const { getFeatureLifecycleMetadata } = await import('../blocks/feature-lifecycle/feature-lifecycle.js');
  const { stage, notice } = getFeatureLifecycleMetadata();
  if (stage) {
    // buildBlock puts string cells in via innerHTML, so pass metadata as text-only elements
    const cell = (text) => {
      const el = document.createElement('p');
      el.textContent = text;
      return el;
    };
    const badge = buildBlock('feature-lifecycle', [
      [cell(stage)],
      [cell(notice)],
    ]);
    const h1 = document.querySelector('h1');
    if (h1) {
      // insert above title; the block floats to the top right
      h1.parentElement.insertBefore(badge, h1);
    } else {
      // insert at top of page
      document.querySelector('main > div').append(badge);
    }
  }
}

/**
 * loads everything needed to get to LCP.
 */
async function loadEager(doc) {
  setLanguageForAccessibility('en');
  customDecorateTemplateAndTheme();
  await decorateFeatureLifecycle();

  await window.hlx.plugins.run('loadEager');

  const main = doc.querySelector('main');
  if (main) {
    decorateMain(main);
    decorateBreadcrumb(main);
    prepareSideNav(main);
    if (!getMetadata('supressframe')) decorateMainHeroClass(main);
    document.body.classList.add('appear');
    await loadSection(main.querySelector('.section'), waitForFirstImage);
  }
}

export const NAV_PATH = '/new-nav';
export const FOOTER_PATH = '/new-footer';

const fragmentCache = new Map();

export function prefetchFragment(path) {
  if (!path || !path.startsWith('/') || path.startsWith('//')) return null;
  if (!fragmentCache.has(path)) {
    const promise = fetch(`${path}.plain.html`)
      .then((resp) => {
        if (!resp.ok) {
          fragmentCache.delete(path);
          return null;
        }
        return resp.text();
      })
      .catch(() => {
        fragmentCache.delete(path);
        return null;
      });
    fragmentCache.set(path, promise);
  }
  return fragmentCache.get(path);
}

/**
 * loads everything that doesn't need to be delayed.
 */
async function loadLazy(doc) {
  if (!getMetadata('supressframe')) {
    prefetchFragment(NAV_PATH);
    prefetchFragment(FOOTER_PATH);
  }

  const main = doc.querySelector('main');

  // NOTE:'.redesign' class is needed for the redesign styles, keep this
  document.body.classList.add('redesign');

  await loadSections(main);
  addBlockLevelInViewAnimation(main);

  loadHeader(doc.querySelector('header'));
  loadFooter(doc.querySelector('footer'));

  loadCSS(`${window.hlx.codeBasePath}/styles/lazy-styles.css`);

  if (getMetadata('supressframe')) {
    doc.querySelector('header').remove();
    doc.querySelector('footer').remove();
  } else {
    // breadcrumb setup
    // loadBreadcrumb(main);
    // sidebar + related style setup
    const aside = main.querySelector('main > aside');
    if (aside) setUpSideNav(main, aside);
    decorateGuideTemplateCodeBlock();
  }

  window.hlx.plugins.run('loadLazy');

  sampleRUM('lazy');

  const hashTarget = window.location.hash ? doc.querySelector(window.location.hash) : null;
  if (hashTarget) {
    // Wait for all images and videos to load before scrolling to hash target
    const media = [...doc.querySelectorAll('main img, main video')];
    await Promise.all(media.map((m) => {
      if (m.complete) return Promise.resolve();
      m.setAttribute('loading', 'eager');
      return new Promise((resolve) => {
        m.addEventListener('load', resolve, { once: true });
        m.addEventListener('error', resolve, { once: true });
        m.addEventListener('loadedmetadata', resolve, { once: true });
      });
    }));
    setTimeout(() => hashTarget.scrollIntoView({ behavior: 'smooth' }), 10);
  }

  // check to see if this is reflected in google indexed page
  document.documentElement.classList.add('index-test-scripts-js-2024-08-23');
}

/**
 * loads everything that happens a lot later, without impacting
 * the user experience.
 */
function loadDelayed() {
  window.setTimeout(() => {
    window.hlx.plugins.load('delayed');
    window.hlx.plugins.run('loadDelayed');
    // eslint-disable-next-line import/no-cycle
    return import('./delayed.js');
  }, 3000);
  // load anything that can be postponed to the latest here
}

/**
 * Decorates the page.
 */
async function loadPage(doc) {
  await window.hlx.plugins.load('eager');
  await loadEager(doc);
  await window.hlx.plugins.load('lazy');
  await loadLazy(doc);
  loadDelayed(doc);
}

/* disable redirect for now
if (window.location.hostname === 'www.hlx.live') {
  const url = `https://www.aem.live${window.location.pathname}${window.location.search}${window.location.hash}`;
  // eslint-disable-next-line no-console
  console.log(`redirecting to ${url}`);
}
*/

if (window.location.hostname === 'www.hlx.page') {
  window.location.replace('https://www.aem.live');
}

loadPage(document);
