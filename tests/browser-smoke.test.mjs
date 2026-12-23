import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Optional development-only runner. Production uses the committed local bundle.
const modulePath = process.env.MAIMEMO_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const project = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFile(resolve(project, path), 'utf8');
const appURL = 'https://tc-apis.maimemo.com/webstudy/app';
const scripts = (await Promise.all(['core/shortcut-utils.js', 'core/settings.js', 'core/typing-engine.js', 'core/reconnect-engine.js', 'core/session-tracker.js', 'content/liquid-glass.js', 'content/maimemo-session.js', 'content/maimemo-page.js', 'content/maimemo-typing.js', 'content/maimemo-reconnect.js', 'content/maimemo-shortcuts.js'].map(read))).join('\n');
const css = `${await read('content/maimemo-page.css')}\n${await read('core/liquid-glass.css')}`;
const studyHTML = await read('tests/fixtures/study.html');
const apiFlag = process.argv.indexOf('--api');
const apiNamespace = apiFlag < 0 ? 'browser' : process.argv[apiFlag + 1];
if (!['browser', 'chrome'].includes(apiNamespace)) throw new Error('--api must be browser or chrome');
const browser = await chromium.launch({ headless: true, executablePath: process.env.MAIMEMO_BROWSER_EXECUTABLE });
const errors = [];
const screenshotDir = process.env.MAIMEMO_SCREENSHOT_DIR;
const mediaSessions = new WeakMap();

async function media(page, colorScheme = 'light', transparency = 'no-preference') {
  await page.emulateMedia({ colorScheme });
  let session = mediaSessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    mediaSessions.set(page, session);
  }
  // Make visual tests independent of the host Windows transparency preference.
  await session.send('Emulation.setEmulatedMedia', { features: [
    { name: 'prefers-color-scheme', value: colorScheme },
    { name: 'prefers-reduced-transparency', value: transparency }
  ] });
}

function storageMock({ initial, apiNamespace }) {
  let stored = initial;
  const listeners = [];
  window.__readStored = () => stored;
  window.__setSettings = async (value) => window[apiNamespace].storage.local.set({ maimemoKeyboardSettings: value });
  window.__rafCount = 0;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (fn) => { window.__rafCount++; return raf(fn); };
  window[apiNamespace] = {
    storage: {
      local: {
        get: async () => {
          if (window.__readFails) throw new Error('simulated read failure');
          return { maimemoKeyboardSettings: stored };
        },
        set: async (next) => {
          if (window.__saveFails) throw new Error('simulated save failure');
          stored = structuredClone(next.maimemoKeyboardSettings);
          for (const listener of listeners) listener({ maimemoKeyboardSettings: { newValue: stored } }, 'local');
        }
      },
      onChanged: { addListener: (listener) => listeners.push(listener) }
    },
    runtime: {
      openOptionsPage: () => { window.__openedOptions = true; },
      getURL: (path) => `http://helper.test/${path}`
    },
    tabs: {
      query: async () => [{ id: 42 }],
      sendMessage: async (id, message) => {
        if (window.__sendFails) throw new Error('simulated missing content script');
        window.__lastMessage = { id, message };
        return { ok: true };
      },
      create: async ({ url }) => { window.__openedURL = url; }
    }
  };
}

async function pageFor(html = studyHTML, initial, url = `${appURL}#/pages/home/index`, content = true, browserOptions = {}, transparency = 'no-preference') {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light', ...browserOptions });
  await media(page, 'light', transparency);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(storageMock, { initial, apiNamespace });
  if (content) await page.addInitScript({ content: scripts });
  // Every request is fulfilled locally. No real account, API or review is used.
  await page.route('**/*', async (route) => {
    const requestURL = new URL(route.request().url());
    if (url.startsWith('https://www.maimemo.com/') && requestURL.hostname === 'tc-apis.maimemo.com') {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body>学习框架测试</body></html>' });
    }
    if (requestURL.hostname === 'helper.test') {
      const path = requestURL.pathname.slice(1);
      if (path === 'assets/maimemo-logo.png') return route.fulfill({ contentType: 'image/png', body: await readFile(resolve(project, path)) });
      if (!/^(core|options|popup|content)\/[a-z-]+\.(html|js|css)$/.test(path)) return route.fulfill({ status: 404, body: '' });
      const types = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
      return route.fulfill({ contentType: types[path.split('.').pop()], body: await read(path) });
    }
    return route.fulfill({ contentType: 'text/html', body: html.replace('<head>', `<head><style>${css}</style>`) });
  });
  await page.goto(url);
  return page;
}

async function frames(page) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}
async function change(page, patch) {
  await page.evaluate(async (patch) => { await window.MaimemoSettings.update(patch); }, patch);
  await frames(page);
}
async function count(page, action) { return page.evaluate((action) => window.__fixture.counts[action], action); }
async function reveal(page) { await page.evaluate(() => window.__fixture.reveal()); await frames(page); }
async function idle(page) {
  const before = await page.evaluate(() => window.__rafCount);
  await page.waitForTimeout(160);
  const after = await page.evaluate(() => window.__rafCount);
  assert.ok(after - before < 4, 'enhancements must settle instead of observing their own mutations forever');
}
async function screenshot(page, name) {
  if (!screenshotDir) return;
  await page.waitForFunction(() => [...document.querySelectorAll('.mm-liquid-mount')].every((layer) => {
    const svg = layer.querySelector('.mm-liquid-surface > svg');
    return svg && Math.abs(parseFloat(svg.style.width) - layer.clientWidth) < 1 && Math.abs(parseFloat(svg.style.height) - layer.clientHeight) < 1;
  }));
  const path = resolve(screenshotDir, name);
  await mkdir(dirname(path), { recursive: true });
  await page.screenshot({ path, fullPage: true });
}

async function checkLayout(page) {
  const layout = await page.evaluate(() => {
    const box = (node) => { const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; };
    const controls = [...document.querySelectorAll('.rev-top-stats > :not(.rest), [data-mm-action]')]
      .filter((node) => node.getBoundingClientRect().width > 0)
      .map((node) => ({ name: node.id || node.getAttribute('data-mm-action') || node.textContent.trim() || node.className, ...box(node) }));
    return {
      width: innerWidth, height: innerHeight, root: box(document.querySelector('.rev-root')),
      nav: box(document.querySelector('.taroify-tabbar')),
      documentHeight: document.scrollingElement.scrollHeight, documentWidth: document.scrollingElement.scrollWidth,
      controls, scrollbars: [...document.querySelectorAll('.rev-top, .rev-scroller')].map((node) => getComputedStyle(node).scrollbarWidth)
    };
  });
  assert.ok(Math.abs(layout.root.y) < 1 && Math.abs(layout.root.height - layout.height) < 1, 'study container must fill the viewport height');
  assert.ok(Math.abs(layout.root.x + layout.root.width - layout.width) < 1, 'study container must use the full available width');
  assert.ok(layout.nav.x + layout.nav.width <= layout.root.x, 'native navigation must stay beside the study container');
  assert.ok(layout.documentHeight <= layout.height + 1 && layout.documentWidth <= layout.width + 1, 'outer page must not scroll');
  assert.ok(layout.scrollbars.every((value) => value === 'none'), 'content scrollbars must stay hidden');
  for (let i = 0; i < layout.controls.length; i++) {
    const a = layout.controls[i];
    assert.ok(a.x >= layout.root.x - 1 && a.x + a.width <= layout.width + 1, `control ${a.name} must stay within the header`);
    for (const b of layout.controls.slice(i + 1)) {
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      assert.ok(overlapX <= 1 || overlapY <= 1, `header controls must not overlap: ${a.name} / ${b.name}`);
    }
  }
}

async function checkRevealPosition(page) {
  await page.evaluate(() => window.__fixture.recall());
  await frames(page);
  await checkWordAndPhoneticCenter(page);
  assert.equal(await page.locator('.rev-top .interp-ctn').count(), 0, 'definition must remain absent until reveal');
  const selectors = ['.rev-top > .phonetic', '.back', '.rev-top-stats > taro-text-core:nth-of-type(1)', '.rev-top-stats > taro-text-core:nth-of-type(2)', ...['forget', 'vague', 'familiar'].map((action) => `[data-mm-action="${action}"]`)];
  assert.equal(await page.locator('#mm-traffic-controls button:disabled').count(), 3, 'all three buttons stay visible but cannot submit before reveal');
  const beforeWord = await page.locator('.rev-top .spelling').boundingBox();
  const before = await Promise.all(selectors.map((selector) => page.locator(selector).boundingBox()));
  await reveal(page);
  await checkWordAndPhoneticCenter(page);
  const typingActive = await page.evaluate(() => document.documentElement.getAttribute('data-mm-typing-active') === 'true');
  const afterWord = await page.locator(typingActive ? '#mm-typing-display' : '.rev-top .spelling').boundingBox();
  const after = await Promise.all(selectors.map((selector) => page.locator(selector).boundingBox()));
  const phonetic = await page.locator('.rev-top > .phonetic').boundingBox();
  const definition = await page.locator('.rev-top .interp-ctn').boundingBox();
  const width = page.viewportSize().width;
  const minimumGap = width <= 700 ? 39 : width <= 900 ? 47 : 199;
  assert.ok(definition.y - (phonetic.y + phonetic.height) >= minimumGap,
    `definition must sit below the phonetic with a deliberate gap at ${width}px`);
  if (width > 900) assert.ok(definition.y >= page.viewportSize().height / 2,
    `definition must sit in the lower half of the desktop viewport at ${width}px`);
  assert.equal(await page.locator('#mm-traffic-controls button:enabled').count(), 3);
  for (const dimension of ['x', 'y', 'width', 'height']) {
    assert.ok(Math.abs(beforeWord[dimension] - afterWord[dimension]) < 2, `word slot must not jump when revealing the definition (${dimension})`);
  }
  for (let i = 0; i < selectors.length; i++) {
    for (const dimension of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(before[i][dimension] - after[i][dimension]) < 1, `${selectors[i]} must not jump when revealing the definition`);
  }
}

async function checkWordAndPhoneticCenter(page) {
  const centers = await page.evaluate(() => {
    const pane = document.querySelector('.rev-top').getBoundingClientRect();
    const typingActive = document.documentElement.getAttribute('data-mm-typing-active') === 'true';
    const word = document.querySelector(typingActive ? '#mm-typing-display .mm-typing-word' : '.rev-top .spelling');
    const range = document.createRange();
    range.selectNodeContents(word);
    const wordText = range.getBoundingClientRect();
    const phonetic = [...document.querySelector('.rev-top > .phonetic').children]
      .map((child) => child.getBoundingClientRect());
    return {
      pane: pane.x + pane.width / 2,
      word: wordText.x + wordText.width / 2,
      phonetic: (Math.min(...phonetic.map((box) => box.left)) + Math.max(...phonetic.map((box) => box.right))) / 2,
    };
  });
  assert.ok(Math.abs(centers.word - centers.pane) < 2, 'visible word text must be centered in the reading pane');
  assert.ok(Math.abs(centers.phonetic - centers.pane) < 2, 'phonetic contents must be centered in the reading pane');
}

async function checkMemoryHistory(page) {
  const native = page.locator('.rev-scroller .memo-history');
  const copy = page.locator('.rev-top #mm-memory-history .memo-history');
  assert.equal(await native.count(), 1);
  assert.equal(await copy.count(), 1, 'history must be shown beneath the definition');
  assert.equal(await copy.textContent(), await native.textContent(), 'the sidebar must preserve the site record verbatim');
  assert.equal(await page.locator('#native-memory-history').count(), 1, 'the view must not duplicate native IDs');
  assert.equal(await native.isVisible(), false, 'only the sidebar history should be visible');
  const definition = await page.locator('.interp-ctn').boundingBox();
  const history = await page.locator('#mm-memory-history').boundingBox();
  assert.ok(history.y >= definition.y + definition.height, 'history must follow the definition');
  const wordBefore = await page.locator('.rev-top .spelling').boundingBox();
  await page.evaluate(() => {
    window.__nativeHistory = document.querySelector('.rev-scroller .memo-history');
    window.__historyHeaderClicks = 0;
    document.querySelector('.rev-top').addEventListener('click', () => window.__historyHeaderClicks++);
    window.__nativeHistory.querySelector('.history-title').textContent = '2026年1月3日 | 记忆 3 次';
    const item = document.createElement('taro-view-core');
    item.className = 'item history_vague';
    item.textContent = 'D2 模糊';
    window.__nativeHistory.querySelector('.items').append(item);
  });
  await frames(page);
  assert.equal(await copy.textContent(), await native.textContent(), 'changes to the real DOM must update the sidebar');
  assert.match(await copy.textContent(), /记忆 3 次/);
  assert.equal(await page.evaluate(() => window.__nativeHistory === document.querySelector('.rev-scroller .memo-history')), true, 'native history nodes must stay owned by the site');
  assert.deepEqual(await page.locator('.rev-top .spelling').boundingBox(), wordBefore, 'history updates must not shift the word');
  await page.locator('#mm-memory-history').click();
  assert.equal(await page.evaluate(() => window.__historyHeaderClicks), 0, 'reading history must not play vocabulary audio');
  await change(page, { appearance: { redesign: false } });
  assert.equal(await page.locator('#mm-memory-history').count(), 0);
  assert.equal(await page.locator('[data-mm-history-source]').count(), 0, 'disabling the layout must restore original history');
  assert.equal(await native.isVisible(), true);
  await change(page, { appearance: { redesign: true } });
  assert.equal(await copy.textContent(), await native.textContent());
  await page.evaluate(() => window.__fixture.recall());
  await frames(page);
  assert.equal(await page.locator('#mm-memory-history').count(), 0, 'changing words must not leave stale history');
  await reveal(page);
  assert.match(await copy.textContent(), /记忆 2 次/, 'a new word must use its own current source');
  assert.doesNotMatch(await copy.textContent(), /记忆 3 次/);
  await page.evaluate(() => {
    for (const node of document.querySelectorAll('.rev-scroller [data-mm-history-source]')) node.remove();
  });
  await frames(page);
  assert.equal(await page.locator('#mm-memory-history').count(), 0, 'words without history must not gain an invented record');
  await page.evaluate(() => window.__fixture.recall());
  await reveal(page);
  await page.evaluate(() => {
    const top = document.querySelector('.rev-top');
    top.querySelector('.interp-ctn')?.remove();
    top.append(document.querySelector('#definition').content.cloneNode(true));
  });
  const remountDefImmediate = await page.locator('.interp-ctn').boundingBox();
  const remountHistoryImmediate = await page.locator('#mm-memory-history').boundingBox();
  assert.ok(remountHistoryImmediate.y >= remountDefImmediate.y + remountDefImmediate.height,
    'history must stay visually below a newly appended definition before the next frame');
  await frames(page);
  const remountDef = await page.locator('.interp-ctn').boundingBox();
  const remountHistory = await page.locator('#mm-memory-history').boundingBox();
  assert.ok(remountHistory.y >= remountDef.y + remountDef.height, 'history must remain below a remounted definition');
  assert.equal(await page.evaluate(() => document.querySelector('.rev-top').lastElementChild?.id), 'mm-memory-history',
    'history panel must move back to the end of .rev-top in DOM order');
  await page.evaluate(() => {
    const root = document.querySelector('.rev-root');
    window.__fixture.recall();
    root.querySelector('.rev-recall-mask')?.remove();
    root.append(document.querySelector('#answer').content.cloneNode(true));
  });
  await frames(page);
  assert.equal(await page.locator('#mm-memory-history').count(), 1);
  await page.evaluate(() => {
    document.querySelector('.rev-top').append(document.querySelector('#definition').content.cloneNode(true));
  });
  await frames(page);
  const staggeredDef = await page.locator('.interp-ctn').boundingBox();
  const staggeredHistory = await page.locator('#mm-memory-history').boundingBox();
  assert.ok(staggeredHistory.y >= staggeredDef.y + staggeredDef.height, 'history must follow a definition mounted after .rev-scroller');
  assert.equal(await page.evaluate(() => document.querySelector('.rev-top').lastElementChild?.id), 'mm-memory-history');
  await page.evaluate(() => {
    const root = document.querySelector('.rev-root');
    const partial = document.createElement('taro-view-core');
    partial.className = 'rev-recall-mask-partial';
    partial.textContent = '例句提示';
    root.append(partial);
  });
  await frames(page);
  assert.equal(await page.locator('#mm-memory-history').count(), 0, 'partial recall mask must not leak history into the left pane');
  assert.equal(await page.locator('[data-mm-history-source]').count(), 0);
  await page.evaluate(() => {
    document.querySelector('.rev-recall-mask-partial')?.remove();
    document.querySelector('.rev-scroller').style.display = 'none';
  });
  await frames(page);
  assert.equal(await page.locator('#mm-memory-history').count(), 0, 'a hidden .rev-scroller must not mount sidebar history');
  await page.evaluate(() => {
    document.querySelector('.rev-scroller').style.display = '';
    window.__fixture.recall();
  });
  await reveal(page);
  await idle(page);
}

async function checkFirstReviewHistory() {
  const page = await pageFor();
  await page.waitForSelector('#mm-study-toolbar');
  await page.evaluate(() => {
    const history = document.querySelector('#answer').content.querySelector('#native-memory-history');
    const empty = document.createElement('taro-text-core');
    empty.className = 'history-empty';
    empty.textContent = '暂无记忆历史';
    history.replaceWith(empty);
  });
  await reveal(page);
  const panel = page.locator('.rev-top #mm-memory-history');
  const nativeHeader = page.locator('.rev-scroller .rev-content-header').filter({ hasText: '记忆历史' });
  const nativeEmpty = page.locator('.rev-scroller .history-empty');
  assert.equal(await panel.count(), 1, 'the first review must place its history section in the left pane');
  assert.equal(await panel.textContent(), '记忆历史暂无记忆历史', 'the sidebar must copy the native empty state');
  assert.equal(await panel.locator('.memo-history').count(), 0, 'an empty state must not invent a review record');
  assert.equal(await nativeHeader.isVisible(), false, 'the right pane must not retain the history heading');
  assert.equal(await nativeEmpty.isVisible(), false, 'the right pane must not duplicate the empty state');
  await page.evaluate(() => document.querySelector('.rev-scroller .history-empty').remove());
  await frames(page);
  assert.equal(await panel.textContent(), '记忆历史', 'an empty container still keeps its heading in the left pane');
  assert.equal(await nativeHeader.isVisible(), false);
  await change(page, { appearance: { redesign: false } });
  assert.equal(await panel.count(), 0);
  assert.equal(await nativeHeader.isVisible(), true, 'disabling the layout restores the native heading');
  assert.equal(await page.locator('[data-mm-history-source]').count(), 0);
  await page.close();
}

async function checkTrafficSelection() {
  const page = await pageFor();
  await page.waitForSelector('#mm-traffic-controls');
  const setWord = async (word, progress) => {
    await page.evaluate(({ word, progress }) => {
      window.__fixture.recall();
      document.querySelector('.rev-top .spelling').textContent = word;
      document.querySelector('.rev-top-stats > taro-text-core:nth-of-type(2)').textContent = progress;
    }, { word, progress });
    await frames(page);
  };
  const selected = async (action) => {
    assert.equal(await page.locator('[data-mm-selected="true"]').count(), 1, 'exactly one choice is highlighted');
    assert.equal(await page.getAttribute(`[data-mm-action="${action}"]`, 'aria-pressed'), 'true');
    for (const other of ['forget', 'vague', 'familiar'].filter((item) => item !== action)) {
      assert.equal(await page.getAttribute(`[data-mm-action="${other}"]`, 'aria-pressed'), 'false');
    }
    const appearance = await page.locator(`[data-mm-action="${action}"]`).evaluate((node) => ({
      opacity: getComputedStyle(node, '::before').opacity,
      shadow: getComputedStyle(node, '::before').boxShadow
    }));
    assert.equal(appearance.opacity, '1', 'selected color must remain bright even when feedback is disabled');
    assert.notEqual(appearance.shadow, 'none', 'selected color must have a visible ring');
  };
  for (const [index, action] of ['familiar', 'vague', 'forget'].entries()) {
    const word = `fixture-word-${index}`;
    await setWord(word, `${index + 1}/300`);
    assert.equal(await page.locator('[data-mm-selected="true"]').count(), 0, 'new word starts without a choice');
    await reveal(page);
    if (index === 1) await page.locator(`[data-feedback="${action}"]`).evaluate((button) => button.click());
    else await page.locator(`[data-mm-action="${action}"]`).click();
    await frames(page);
    await selected(action);
    await setWord('next-word', `${index + 2}/300`);
    assert.equal(await page.locator('[data-mm-selected="true"]').count(), 0, 'next word must not inherit the previous color');
    await setWord(word, `${index + 1}/300`);
    assert.equal(await page.locator('#mm-traffic-controls button:disabled').count(), 3);
    for (const width of [320, 390, 800, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await frames(page);
      await selected(action);
      const box = await page.locator(`[data-mm-action="${action}"]`).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width, 'selected control stays on screen');
    }
    await reveal(page);
    await selected(action);
    if (index === 0) {
      await page.locator('[data-mm-action="forget"]').click();
      await frames(page);
      await selected('forget');
      await setWord('next-word', '2/300');
      await setWord(word, '1/300');
      await selected('forget');
    }
  }
  await page.close();
}

try {
  await checkTrafficSelection();
  const page = await pageFor();
  await page.waitForSelector('#mm-study-toolbar');
  await page.waitForFunction(() => document.querySelector('#mm-brand-logo')?.naturalWidth > 0);
  await page.waitForSelector('#mm-study-toolbar .glass__warp');
  assert.equal(await page.locator('.mm-wordmark, .mm-reveal-hint').count(), 0, 'removed toolbar text must not be recreated');
  assert.equal(await page.locator('.rev-top-stats #mm-study-toolbar').count(), 1, 'theme button belongs inside the site header');
  assert.equal(await page.locator('#mm-traffic-controls button:disabled').count(), 3);
  await page.locator('[data-mm-action="forget"]').evaluate((button) => button.click());
  assert.equal(await count(page, 'forget'), 0, 'disabled recall controls must not submit');
  const wordBefore = await page.locator('.rev-top .spelling').boundingBox();
  await checkWordAndPhoneticCenter(page);
  assert.equal(await page.getAttribute('html', 'data-mm-theme'), 'light');
  assert.equal(await page.locator('.taro__toast').isVisible(), false);
  await screenshot(page, 'study-recall.png');
  await page.keyboard.press('4');
  assert.equal(await count(page, 'wellFamiliar'), 0, '熟知 must wait for the answer');
  await page.keyboard.press('Space');
  await page.waitForSelector('[data-mm-action="familiar"]');
  await page.waitForSelector('[data-mm-liquid-surface="definition"] .glass__warp');
  await page.waitForFunction(() => [...document.querySelectorAll('.mm-liquid-mount')].every((layer) => {
    return [...layer.children].every((child) => Math.abs(child.getBoundingClientRect().width - layer.clientWidth) < 1);
  }));
  await page.waitForSelector('[data-mm-refraction="true"]');
  assert.ok(await page.locator('[data-mm-refraction="true"]').evaluateAll((nodes) => nodes.every((node) => getComputedStyle(node).backdropFilter.includes('url('))), 'the upstream SVG must sample the host backdrop');
  assert.equal(await page.locator('.rev-scroller .phrase-phrase').first().evaluate((node) => Boolean(node.closest('.mm-liquid-mount')) || getComputedStyle(node).filter !== 'none'), false, 'glass filters must not warp the learning text');
  const typingActive = await page.evaluate(() => document.documentElement.getAttribute('data-mm-typing-active') === 'true');
  const wordAfter = await page.locator(typingActive ? '#mm-typing-display' : '.rev-top .spelling').boundingBox();
  await checkWordAndPhoneticCenter(page);
  assert.ok(Math.abs(wordBefore.y - wordAfter.y) < 1, 'revealing the answer must keep the word in place');
  await checkLayout(page);
  const positions = await page.locator('[data-mm-action]').evaluateAll((buttons) => Object.fromEntries(buttons.map((button) => [button.dataset.mmAction, button.getBoundingClientRect().x])));
  assert.ok(positions.forget < positions.vague && positions.vague < positions.familiar, 'traffic lights must be red, yellow, green');
  assert.match(await page.getAttribute('[data-mm-action="forget"]', 'data-mm-tooltip'), /忘记 · 3 · 今日 \/ 1 天后/);
  await page.locator('[data-mm-action="forget"]').hover();
  assert.equal(await page.locator('[data-mm-action="forget"]').evaluate((node) => getComputedStyle(node, '::after').visibility), 'visible');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-mm-action="forget"]'), '::after').opacity === '1');
  const definitionBeforeHover = await page.locator('.interp-ctn').boundingBox();
  await page.locator('.interp-ctn').hover();
  await frames(page);
  assert.deepEqual(await page.locator('.interp-ctn').boundingBox(), definitionBeforeHover, 'glass hover effects must not move or stretch the native card');
  await change(page, { typing: { enabled: false } });
  await screenshot(page, 'study-light.png');
  await idle(page);
  await change(page, { appearance: { theme: 'dark' }, typing: { enabled: true } });
  assert.equal(await page.getAttribute('html', 'data-mm-theme'), 'dark');
  await screenshot(page, 'study-dark.png');
  await checkMemoryHistory(page);
  await page.keyboard.press('1');
  assert.equal(await count(page, 'familiar'), 1, 'native handlers must not double-submit');
  await reveal(page);
  await page.evaluate(() => {
    document.querySelector('[data-feedback="vague"]').firstChild.textContent = '不确定';
    document.querySelector('[data-feedback="forget"]').firstChild.textContent = '不认识';
  });
  await frames(page);
  assert.match(await page.getAttribute('[data-mm-action="vague"]', 'data-mm-tooltip'), /^不确定/);
  assert.match(await page.getAttribute('[data-mm-action="forget"]', 'data-mm-tooltip'), /^不认识/);
  for (const [key, action] of [['2', 'vague'], ['3', 'forget']]) {
    await reveal(page);
    await page.keyboard.press(key);
    assert.equal(await count(page, action), 1, `${action} must click the native control exactly once`);
  }
  // Well-familiar double-press protection: first press arms confirmation pill, Escape cancels, second press submits.
  await reveal(page);
  await page.keyboard.press('4');
  assert.equal(await count(page, 'wellFamiliar'), 0, 'first wellFamiliar press must arm confirmation instead of submitting');
  assert.equal(await page.locator('#mm-confirm-pill').isVisible(), true);
  assert.match(await page.locator('#mm-confirm-pill').textContent(), /再按一次 4 确认「熟知」/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#mm-confirm-pill').count(), 0, 'Escape must cancel armed confirmation');
  await page.keyboard.press('4');
  assert.equal(await count(page, 'wellFamiliar'), 0);
  await page.keyboard.press('4');
  assert.equal(await count(page, 'wellFamiliar'), 1, 'second wellFamiliar press within window must submit once');
  assert.equal(await page.locator('#mm-confirm-pill').count(), 0);
  await change(page, { wellFamiliarConfirm: false });
  await reveal(page);
  await page.keyboard.press('4');
  assert.equal(await count(page, 'wellFamiliar'), 2, 'turning off wellFamiliarConfirm restores single-press submission');
  await change(page, { wellFamiliarConfirm: true });
  assert.equal(await count(page, 'menu'), 0, '熟知 must never open the shared-class menu');
  await change(page, { typing: { enabled: false }, shortcuts: { familiar: 'q' } });
  await reveal(page);
  assert.match(await page.getAttribute('[data-mm-action="familiar"]', 'aria-label'), /认识 · Q/);
  await page.keyboard.down('q');
  await page.keyboard.down('q');
  await page.keyboard.up('q');
  assert.equal(await count(page, 'familiar'), 2, 'a held key must submit once');
  assert.deepEqual(await page.evaluate(() => window.__nativeEvents.filter((event) => event.endsWith(':q'))), [], 'custom letters must not reach spelling listeners');
  await reveal(page);
  await page.locator('#typing').evaluate((input) => input.classList.remove('hidden'));
  await page.locator('#typing').press('q');
  assert.equal(await page.locator('#typing').inputValue(), 'q');
  assert.equal(await count(page, 'familiar'), 2, 'typing must be protected');
  await page.locator('#typing').evaluate((input) => { input.blur(); input.classList.add('hidden'); });
  await page.locator('[data-mm-action="forget"]').focus();
  await page.keyboard.press('Space');
  assert.equal(await count(page, 'forget'), 2, 'Space must activate a focused traffic light once even when it rerenders');
  await reveal(page);
  await page.locator('[data-mm-action="vague"]').focus();
  await page.keyboard.press('Enter');
  assert.equal(await count(page, 'vague'), 2, 'custom controls must support Enter');
  await change(page, { enabled: false });
  await reveal(page);
  assert.match(await page.getAttribute('[data-mm-action="familiar"]', 'aria-label'), /扩展快捷键已停用/);
  await page.keyboard.press('q');
  assert.equal(await count(page, 'familiar'), 2);
  await change(page, { enabled: true, typing: { enabled: true }, shortcuts: { familiar: 'Alt+q' } });
  await page.keyboard.press('Alt+q');
  assert.equal(await count(page, 'familiar'), 3);
  await reveal(page);
  await change(page, { appearance: { trafficLights: false } });
  assert.equal(await page.locator('[data-mm-action]').count(), 0, 'disabling traffic lights restores the original controls');
  assert.equal(await page.getAttribute('[data-feedback="familiar"]', 'aria-label'), null);
  const leftBack = await page.locator('.back').boundingBox();
  const container = await page.locator('.rev-root').boundingBox();
  assert.ok(leftBack.x - container.x <= 26, 'turning traffic lights off must reclaim the reserved left space');
  assert.equal(await page.locator('[data-feedback="familiar"]').isVisible(), true, 'native feedback controls return when traffic lights are disabled');
  await page.evaluate(() => window.__fixture.recall());
  await frames(page);
  assert.deepEqual(await page.locator('.back').boundingBox(), leftBack, 'the left-aligned back button must stay put across recall and reveal');
  await reveal(page);
  await change(page, { appearance: { trafficLights: true, theme: 'system' } });
  await media(page, 'dark');
  await frames(page);
  assert.equal(await page.getAttribute('html', 'data-mm-theme'), 'dark');
  await change(page, { appearance: { theme: 'light' } });
  assert.equal(await page.getAttribute('html', 'data-mm-theme'), 'light', 'explicit light overrides a dark system');
  await page.evaluate(() => {
    window.__headerClicks = 0;
    document.querySelector('.rev-top').addEventListener('click', () => window.__headerClicks++);
  });
  await page.locator('#mm-theme-toggle').click();
  await page.waitForFunction(() => document.documentElement.getAttribute('data-mm-theme') === 'dark');
  assert.equal(await page.evaluate(() => window.__readStored().appearance.theme), 'dark', 'the page theme switch must persist');
  assert.equal(await page.evaluate(() => window.__readStored().shortcuts.familiar), 'Alt+Q');
  assert.equal(await page.evaluate(() => window.__headerClicks), 0, 'theme switching must not trigger header audio');
  await change(page, { appearance: { theme: 'light' } });
  await page.setViewportSize({ width: 390, height: 844 });
  await frames(page);
  await checkRevealPosition(page);
  await checkLayout(page);
  await page.locator('[data-mm-action="forget"]').hover();
  await screenshot(page, 'study-mobile.png');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'narrow screens must not overflow horizontally');
  const card = await page.locator('.rev-root').boundingBox();
  assert.ok(card.y + card.height <= 845, 'card and scrollable content must fit the viewport');
  for (const viewport of [{ width: 320, height: 568 }, { width: 800, height: 720 }, { width: 1880, height: 1000 }]) {
    await page.setViewportSize(viewport);
    await frames(page);
    await checkRevealPosition(page);
    await checkLayout(page);
    await change(page, { appearance: { trafficLights: false } });
    await checkLayout(page);
    const back = await page.locator('.back').boundingBox();
    const root = await page.locator('.rev-root').boundingBox();
    assert.ok(back.x - root.x <= 26, 'disabled traffic lights must also reclaim space on small screens');
    await change(page, { appearance: { trafficLights: true } });
  }
  await page.locator('[data-tab="1"]').click();
  await frames(page);
  assert.equal(await page.locator('#mm-memory-history').count(), 0, 'cached review history must not remain visible on other tabs');
  assert.equal(await page.locator('#selection-page').isVisible(), true, 'side navigation must retain the original tab handler');
  assert.equal(await page.getAttribute('html', 'data-mm-home-layout'), 'true', 'side rail must persist across home tabs');
  await page.locator('[data-tab="2"]').click();
  await frames(page);
  assert.equal(await page.locator('#profile-page').isVisible(), true);
  await page.locator('[data-tab="0"]').click();
  await frames(page);
  assert.equal(await page.locator('.rev-root').isVisible(), true);
  assert.deepEqual(await page.evaluate(() => window.__tabClicks), [1, 1, 1]);
  await checkLayout(page);
  await page.evaluate(() => {
    const container = document.querySelector('.rev-scroller .rev-content-container');
    const sample = container.querySelector('.phrase-root');
    for (let i = 0; i < 24; i++) container.append(sample.cloneNode(true));
    document.querySelector('.interp-text').textContent += '\n长释义测试。'.repeat(45);
  });
  await frames(page);
  const headerBeforeScroll = await page.locator('.rev-top-stats').boundingBox();
  await page.locator('.rev-scroller').hover();
  await page.mouse.wheel(0, 700);
  await page.waitForFunction(() => document.querySelector('.rev-scroller').scrollTop > 0);
  await page.locator('#mm-typing-display').hover();
  await page.mouse.wheel(0, 400);
  await page.waitForFunction(() => document.querySelector('.rev-top').scrollTop > 0);
  assert.deepEqual(await page.locator('.rev-top-stats').boundingBox(), headerBeforeScroll, 'scrolling long content must not move the header');
  assert.equal(await page.evaluate(() => scrollY), 0, 'wheel scrolling must remain inside the content panes');
  await checkLayout(page);
  await page.evaluate(() => { location.hash = '#/pages/search/index'; });
  await frames(page);
  assert.equal(await page.getAttribute('html', 'data-mm-study'), 'false');
  assert.equal(await page.getAttribute('html', 'data-mm-home-layout'), 'false');
  assert.equal(await page.locator('#mm-memory-history, [data-mm-history-source]').count(), 0, 'history changes must be reversible on route exit');
  assert.equal(await page.locator('.mm-liquid-mount').count(), 0, 'glass roots must be removed outside their active pages');
  assert.equal(await page.locator('[data-mm-study-shell]').count(), 0, 'layout overrides must be removed outside the home route');
  assert.equal(await page.locator('#mm-study-toolbar').isVisible(), false);
  assert.equal(await page.locator('[data-mm-action]').count(), 0, 'cached review DOM must not stay decorated on another route');
  await idle(page);
  await page.close();
  console.log('study page: actions, suppression, input protection, accessibility, themes, tooltip updates and layout passed');
  console.log('layout: full viewport, stable reveal positions, native side tabs and isolated scrolling passed at 320/390/800/1440/1880 widths');
  console.log('memory history: source fidelity, live updates, native DOM ownership, word changes and restoration passed');

  await checkFirstReviewHistory();
  console.log('memory history: first-review empty state and heading placement passed');

  const firefoxBranch = await pageFor(studyHTML, undefined, `${appURL}#/pages/home/index`, true, {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0'
  });
  await firefoxBranch.waitForSelector('#mm-study-toolbar .glass__warp');
  assert.equal(await firefoxBranch.locator('[data-mm-refraction]').count(), 0, 'Firefox must omit unsupported displacement');
  const firefoxGlass = await firefoxBranch.locator('[data-mm-liquid-surface]').first().evaluate((node) => ({
    inline: node.getAttribute('style'), backdrop: getComputedStyle(node).backdropFilter,
    reducedTransparency: matchMedia('(prefers-reduced-transparency: reduce)').matches
  }));
  assert.ok(firefoxGlass.backdrop.includes('blur('), `Firefox branch must keep the glass blur: ${JSON.stringify(firefoxGlass)}`);
  await firefoxBranch.keyboard.press('Space');
  await firefoxBranch.waitForSelector('[data-mm-liquid-surface="definition"] .glass__warp');
  await screenshot(firefoxBranch, 'study-firefox-branch.png');
  await firefoxBranch.keyboard.press('1');
  assert.equal(await count(firefoxBranch, 'familiar'), 1);
  await firefoxBranch.close();
  console.log('Liquid Glass: actual component, non-interfering backgrounds and Firefox compatibility branch passed (UA simulation, not native Gecko).');

  const entryHTML = `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <label class="index__checkbox"><input type="checkbox">我已阅读</label><button class="index__action-btn">开始学习</button>
    <script>window.__startClicks=0; window.__checkboxClicks=0;
    const checkbox=document.querySelector('input');
    checkbox.addEventListener('change',()=>{window.__checkboxClicks++;
    setTimeout(()=>document.body.append(document.createElement('span')),5);
    setTimeout(()=>{
      const button=document.querySelector('button'); const replacement=button.cloneNode(true); const checked=checkbox.checked;
      replacement.onclick=()=>{if(checked)window.__startClicks++}; button.replaceWith(replacement);
    },25)});<\/script></body></html>`;
  const entry = await pageFor(entryHTML, undefined, `${appURL}#/pages/index/index`);
  try { await entry.waitForFunction(() => window.__startClicks === 1, null, { timeout: 5000 }); }
  catch (error) {
    console.error('auto entry fixture diagnostics', await entry.evaluate(() => ({
      startClicks: window.__startClicks, checkboxClicks: window.__checkboxClicks,
      checked: document.querySelector('input')?.checked,
      button: document.querySelector('button')?.outerHTML,
      settings: window.__readStored(), rafCount: window.__rafCount
    })), errors);
    throw error;
  }
  await idle(entry);
  assert.equal(await entry.evaluate(() => window.__checkboxClicks), 1, 'auto entry must check once and wait for React-style rerender');
  await entry.evaluate(() => { document.body.append(document.createElement('div')); });
  await frames(entry);
  assert.equal(await entry.evaluate(() => window.__startClicks), 1, 'other mutations must not start repeatedly');
  await entry.close();
  const off = await pageFor(entryHTML, { autoStart: false }, `${appURL}#/pages/index/index`);
  await frames(off);
  assert.equal(await off.locator('input').isChecked(), false, 'saved opt-out must apply before any automated click');
  await off.close();
  const checkedHTML = entryHTML.replace('type="checkbox"', 'type="checkbox" checked').replace('window.__startClicks=0;', 'window.__startClicks=0; document.querySelector("button").onclick=()=>window.__startClicks++;');
  const checked = await pageFor(checkedHTML, undefined, `${appURL}#/pages/index/index`);
  await checked.waitForFunction(() => window.__startClicks === 1);
  assert.equal(await checked.locator('input').isChecked(), true, 'an already checked agreement must never be toggled off');
  await checked.close();
  console.log('auto entry: asynchronous checkbox state, once-only entry, prechecked state and opt-out passed');

  const outer = await pageFor('<html><head></head><body><nav class="navbar-momo">导航</nav><footer class="footer-border">页脚</footer><iframe src="https://tc-apis.maimemo.com/webstudy/app"></iframe></body></html>', undefined, 'https://www.maimemo.com/home/web_study');
  await outer.waitForFunction(() => document.documentElement.getAttribute('data-mm-clean') === 'true');
  assert.equal(await outer.locator('.navbar-momo').isVisible(), false);
  const iframe = await outer.locator('iframe').boundingBox();
  assert.equal(iframe.width, 1440);
  assert.equal(iframe.height, 1000);
  await change(outer, { appearance: { cleanPage: false } });
  assert.equal(await outer.locator('.navbar-momo').isVisible(), true);
  await change(outer, { appearance: { cleanPage: true } });
  await outer.locator('iframe').evaluate((frame) => frame.setAttribute('src', 'about:blank'));
  await frames(outer);
  assert.equal(await outer.getAttribute('html', 'data-mm-clean'), 'false', 'a frame navigating away must restore the wrapper');
  await outer.close();
  console.log('wrapper cleanup: frame-only targeting, viewport fill and rollback passed');

  const options = await pageFor('', { enabled: false, shortcuts: { familiar: 'q' }, appearance: { theme: 'dark' } }, 'http://helper.test/options/options.html', false);
  await options.waitForFunction(() => !document.querySelector('#save').disabled);
  assert.equal(await options.locator('#shortcut-familiar').inputValue(), 'Q');
  assert.equal(await options.getAttribute('html', 'data-theme'), 'dark');
  await options.locator('#shortcut-vague').press('q');
  await options.locator('#save').click();
  assert.match(await options.locator('#status').textContent(), /快捷键重复/);
  assert.equal(await options.locator('#shortcut-vague').getAttribute('aria-invalid'), 'true', 'options duplicate check must mark conflicting fields');
  await options.locator('#shortcut-vague').press('Escape');
  assert.equal(await options.locator('#shortcut-vague').inputValue(), '2', 'options Escape must undo shortcut edit to saved value');
  await options.locator('#shortcut-wellFamiliar').press('Delete');
  assert.equal(await options.locator('#shortcut-wellFamiliar').inputValue(), '', 'options Delete must clear shortcut');
  await options.locator('#shortcut-wellFamiliar').press('Escape');
  assert.equal(await options.locator('#shortcut-wellFamiliar').inputValue(), '4');
  await options.locator('#shortcut-wellFamiliar').press('Backspace');
  assert.equal(await options.locator('#shortcut-wellFamiliar').inputValue(), '', 'options Backspace must clear shortcut');
  await options.locator('#shortcut-wellFamiliar').press('4');
  await options.locator('#shortcut-vague').press('w');
  await options.locator('#autoStart').uncheck();
  await options.locator('#autoReconnect').uncheck();
  await options.locator('#wellFamiliarConfirm').uncheck();
  await options.locator('#theme').selectOption('light');
  await options.locator('#glass').selectOption('system');
  await options.locator('#save').click();
  await options.waitForFunction(() => document.querySelector('#status').textContent.includes('已保存'));
  const saved = await options.evaluate(() => window.__readStored());
  assert.equal(saved.autoStart, false);
  assert.equal(saved.autoReconnect, false);
  assert.equal(saved.wellFamiliarConfirm, false);
  assert.equal(saved.enabled, false);
  assert.equal(saved.appearance.theme, 'light');
  assert.equal(saved.appearance.glass, 'system');
  assert.equal(saved.shortcuts.familiar, 'Q');
  assert.equal(saved.shortcuts.vague, 'W');
  await screenshot(options, 'settings.png');
  await options.close();
  const popup = await pageFor('', saved, 'http://helper.test/popup/popup.html', false);
  await popup.setViewportSize({ width: 400, height: 600 });
  await popup.waitForFunction(() => !document.querySelector('#enabled').disabled);
  await popup.locator('[data-theme-value="dark"]').click();
  await popup.locator('#enabled').check();
  const popupSaved = await popup.evaluate(() => window.__readStored());
  assert.equal(popupSaved.appearance.theme, 'dark');
  assert.equal(popupSaved.autoStart, false, 'popup updates must preserve every unrelated preference');
  assert.equal(popupSaved.autoReconnect, false, 'popup updates must preserve autoReconnect preference');
  assert.equal(popupSaved.wellFamiliarConfirm, false, 'popup updates must preserve wellFamiliarConfirm preference');
  assert.equal(popupSaved.shortcuts.familiar, 'Q');
  assert.equal(popupSaved.appearance.glass, 'system', 'popup updates must preserve the chosen glass mode');
  await popup.locator('#shortcut-familiar').press('f');
  await popup.locator('#shortcut-vague').press('f');
  await popup.locator('#save-shortcuts').click();
  assert.match(await popup.locator('#status').textContent(), /快捷键重复/);
  assert.equal((await popup.evaluate(() => window.__readStored())).shortcuts.familiar, 'Q', 'invalid edits must not reach storage');
  await popup.locator('#shortcut-vague').press('d');
  await popup.locator('#trafficLights').uncheck();
  assert.equal(await popup.locator('#shortcut-familiar').inputValue(), 'F', 'quick switches must preserve unsaved shortcut drafts');
  await popup.locator('#save-shortcuts').click();
  assert.equal((await popup.evaluate(() => window.__readStored())).shortcuts.familiar, 'F');
  await popup.locator('#shortcut-familiar').press('g');
  await popup.locator('#shortcut-familiar').press('Escape');
  assert.equal(await popup.locator('#shortcut-familiar').inputValue(), 'F');
  await popup.locator('#shortcut-wellFamiliar').press('Delete');
  await popup.evaluate(() => { window.__saveFails = true; });
  await popup.locator('#save-shortcuts').click();
  assert.match(await popup.locator('#status').textContent(), /保存失败/);
  assert.equal(await popup.locator('#shortcut-wellFamiliar').inputValue(), '', 'failed writes must keep the user draft');
  await popup.evaluate(() => { window.__saveFails = false; });
  await popup.locator('#save-shortcuts').click();
  assert.equal((await popup.evaluate(() => window.__readStored())).shortcuts.wellFamiliar, '');
  for (const flag of ['redesign', 'cleanPage', 'hideToasts']) await popup.locator(`#${flag}`).uncheck();
  await popup.locator('#autoStart').check();
  await popup.locator('#autoReconnect').check();
  await popup.locator('#glass').selectOption('solid');
  const quick = await popup.evaluate(() => window.__readStored());
  assert.equal(quick.autoStart, true);
  assert.equal(quick.autoReconnect, true);
  assert.equal(quick.appearance.glass, 'solid');
  for (const flag of ['redesign', 'trafficLights', 'cleanPage', 'hideToasts']) assert.equal(quick.appearance[flag], false);
  await popup.locator('#reload-settings').click();
  assert.equal(await popup.locator('#shortcut-familiar').inputValue(), 'F');
  await popup.locator('#reapply-page').click();
  assert.equal((await popup.evaluate(() => window.__lastMessage)).message.type, 'maimemo:reapply');
  assert.match(await popup.locator('#status').textContent(), /已重新应用/);
  await popup.evaluate(() => { window.__sendFails = true; });
  await popup.locator('#reapply-page').click();
  assert.match(await popup.locator('#status').textContent(), /页面未连接/);
  await popup.locator('#reset-shortcuts').click();
  assert.equal((await popup.evaluate(() => window.__readStored())).shortcuts.familiar, 'F', 'default shortcuts must wait for explicit save');
  await popup.locator('#save-shortcuts').click();
  assert.equal((await popup.evaluate(() => window.__readStored())).shortcuts.familiar, '1');
  assert.equal((await popup.evaluate(() => window.__readStored())).appearance.theme, 'dark', 'restoring shortcuts must not reset appearance');
  await screenshot(popup, 'popup.png');
  const popupStatus = await popup.locator('#status').boundingBox();
  assert.ok(popupStatus.y + popupStatus.height <= 600, 'save results must remain visible within a real popup-sized viewport');
  await popup.evaluate(() => { window.__readFails = true; });
  await popup.locator('#reload-settings').click();
  assert.match(await popup.locator('#status').textContent(), /设置读取失败/);
  await popup.evaluate(() => { window.__readFails = false; });
  await popup.locator('#reload-settings').click();
  assert.match(await popup.locator('#status').textContent(), /已读取/);
  await popup.locator('#open-options').click();
  assert.equal(await popup.evaluate(() => window.__openedOptions), true);
  await popup.close();
  const opaque = await pageFor('', { ...saved, appearance: { ...saved.appearance, glass: 'system' } }, 'http://helper.test/options/options.html', false, {}, 'reduce');
  await opaque.waitForSelector('#save .glass__warp');
  assert.equal(await opaque.locator('#save').evaluate((node) => getComputedStyle(node).backdropFilter), 'none', 'system mode must respect reduced transparency');
  const primaryFill = await opaque.locator('#save .mm-liquid-mount').evaluate((node) => getComputedStyle(node).backgroundColor);
  assert.match(primaryFill, /35, 48, 62/, 'the save button must retain a dark background with its white text');
  await opaque.locator('#glass').selectOption('full');
  assert.ok(await opaque.locator('#save').evaluate((node) => getComputedStyle(node).backdropFilter.includes('url(')), 'explicit full glass must work even when the system reduces transparency');
  await opaque.locator('#glass').selectOption('solid');
  assert.equal(await opaque.locator('#save').evaluate((node) => getComputedStyle(node).backdropFilter), 'none');
  await opaque.close();
  console.log('settings and popup: migration, recording, validation, persistence and partial updates passed');
  const typingPage = await pageFor(studyHTML, { shortcuts: { reveal: 'R', familiar: 'q' } });
  await frames(typingPage);
  assert.equal(await typingPage.evaluate(() => document.documentElement.getAttribute('data-mm-typing-active')), 'false', 'recall page must not activate typing');
  await typingPage.keyboard.press('r');
  await frames(typingPage);
  assert.equal(await count(typingPage, 'reveal'), 1, 'letter shortcuts on recall page must still trigger reveal');
  assert.equal(await typingPage.evaluate(() => document.documentElement.getAttribute('data-mm-typing-active')), 'true', 'revealed page must activate in-place typing');
  assert.equal(await typingPage.locator('#mm-typing-display').getAttribute('data-mm-hidden-word'), 'true');
  assert.equal(await typingPage.locator('#mm-typing-display .mm-typing-word').textContent(), '\u00a0'.repeat('serendipity'.length), 'hidden mode must not show untyped target letters');
  await typingPage.keyboard.press('s');
  await typingPage.keyboard.press('a');
  assert.equal(await typingPage.locator('#mm-typing-display .mm-typing-char[data-state="wrong"]').textContent(), 'a');
  await typingPage.keyboard.press('Backspace');
  assert.equal(await typingPage.locator('#mm-typing-display .mm-typing-char[data-state="wrong"]').count(), 0);
  await typingPage.keyboard.press('Tab');
  assert.equal(await typingPage.locator('#mm-typing-display').getAttribute('data-mm-hidden-word'), 'false', 'Tab should temporarily reveal the target word');
  await typingPage.keyboard.press('Tab');
  assert.equal(await typingPage.locator('#mm-typing-display').getAttribute('data-mm-hidden-word'), 'true');
  for (const ch of 'erendipity') await typingPage.keyboard.press(ch);
  assert.equal(await typingPage.locator('#mm-typing-display').getAttribute('data-mm-complete'), 'true');
  assert.equal(await typingPage.locator('#mm-typing-display .mm-typing-hint').textContent(), '', 'completed word must not render completion hint text');
  await typingPage.keyboard.press('q');
  await frames(typingPage);
  assert.equal(await count(typingPage, 'familiar'), 1, 'letter feedback shortcuts must work immediately after typing completes');
  assert.equal(await typingPage.evaluate(() => document.documentElement.getAttribute('data-mm-typing-active')), 'false', 'returning to recall must deactivate typing');
  await reveal(typingPage);
  // Punctuation must be revealed during hidden-word dictation while letters stay blank.
  await typingPage.evaluate(() => {
    window.__fixture.recall();
    document.querySelector('.rev-top .spelling').textContent = 'well-known';
    document.querySelector('.rev-top-stats > taro-text-core:nth-of-type(2)').textContent = '58/300';
  });
  await frames(typingPage);
  await reveal(typingPage);
  assert.equal(await typingPage.locator('#mm-typing-display .mm-typing-word').textContent(), `${'\u00a0'.repeat(4)}-${'\u00a0'.repeat(5)}`, 'hyphen must be visibly revealed in hidden dictation mode');
  assert.equal(await typingPage.locator('#mm-typing-display .mm-typing-char[data-punctuation="true"]').textContent(), '-');
  for (const ch of 'well-known') await typingPage.keyboard.press(ch);
  assert.equal(await typingPage.locator('#mm-typing-display').getAttribute('data-mm-complete'), 'true');
  // Session summary and hard-words drawer: typing error on serendipity + forget on well-known -> Anki CSV export.
  await typingPage.keyboard.press('3');
  await frames(typingPage);
  assert.equal(await typingPage.locator('#mm-session-toggle .mm-session-badge').textContent(), '2', 'both typing-error word and forgotten word must appear in hard-words badge');
  await typingPage.locator('#mm-session-toggle').click();
  await typingPage.waitForSelector('#mm-session-panel:not([hidden])');
  assert.match(await typingPage.locator('#mm-session-panel').textContent(), /已复习/);
  assert.match(await typingPage.locator('#mm-session-panel').textContent(), /本次难词本 \(2\)/);
  // While the session drawer is open, shortcuts must not fire behind it.
  const revealsBefore = await count(typingPage, 'reveal');
  await typingPage.keyboard.press('r');
  assert.equal(await count(typingPage, 'reveal'), revealsBefore, 'shortcuts must not fire while session panel is open');
  const exportedCsv = await typingPage.evaluate(() => window.MaimemoSession.exportAnkiCsv());
  assert.ok(exportedCsv.startsWith('\uFEFF#separator:Comma\n#html:false\n#columns:Front,Back,Tags\n#tags column:3\n'));
  assert.ok(exportedCsv.includes('"well-known"'));
  assert.ok(exportedCsv.includes('"serendipity"'));
  assert.ok(exportedCsv.includes('maimemo::forget'));
  assert.ok(exportedCsv.includes('maimemo::typing-error'));
  await typingPage.locator('#mm-session-panel .mm-hard-remove').first().click();
  assert.match(await typingPage.locator('#mm-session-panel').textContent(), /本次难词本 \(1\)/);
  await typingPage.locator('#mm-clear-session').click();
  assert.match(await typingPage.locator('#mm-session-panel').textContent(), /本次难词本 \(0\)/);
  assert.equal(await typingPage.locator('#mm-session-toggle .mm-session-badge').isVisible(), false);
  await typingPage.keyboard.press('Escape');
  assert.equal(await typingPage.locator('#mm-session-panel').isVisible(), false, 'Escape must close session panel');
  await reveal(typingPage);
  await typingPage.locator('#mm-typing-toggle').click();
  await frames(typingPage);
  assert.equal(await typingPage.evaluate(() => document.documentElement.getAttribute('data-mm-typing-active')), 'false', 'toolbar toggle should disable typing immediately');
  await idle(typingPage);
  await typingPage.close();
  console.log('in-place typing, punctuation reveal & session hard-words Anki CSV export passed');

  const reconnectPage = await pageFor(studyHTML);
  await reconnectPage.waitForFunction(() => document.documentElement.getAttribute('data-mm-auto-reconnect') === 'true');
  const initialLocks = await reconnectPage.evaluate(async () => (await navigator.locks.query()).held.map((lock) => lock.name));
  assert.ok(initialLocks.some((name) => name.startsWith('mm-study-keepalive-')), 'active study page must hold a keepalive Web Lock');
  await reconnectPage.evaluate(() => {
    window.__retryClicks = 0;
    window.__otherRetryClicks = 0;
    window.__cancelClicks = 0;
    window.__hideTimers = [];
    window.__showTaroDisconnectModal = () => {
      let el = document.querySelector('.taro__modal.disconnect-test');
      if (!el) {
        el = document.createElement('div');
        el.className = 'taro__modal disconnect-test';
        el.style.opacity = '0';
        el.innerHTML = '<div class="taro-modal__content"><div class="taro-modal__title">连接中断</div><div class="taro-modal__text">长时间闲置或者网络不好会导致连接断开，请重试</div><div class="taro-modal__foot"><div class="taro-model__btn taro-model__cancel">取消</div><div class="taro-model__btn taro-model__confirm">重试</div></div></div>';
        document.body.append(el);
      }
      for (const timer of window.__hideTimers.splice(0)) clearTimeout(timer);
      el.style.display = 'block';
      const hide = () => {
        window.__hideTimers.push(setTimeout(() => {
          el.style.opacity = '0';
          window.__hideTimers.push(setTimeout(() => { el.style.display = 'none'; }, 200));
        }, 0));
      };
      el.querySelector('.taro-model__confirm').onclick = () => { window.__retryClicks++; hide(); };
      el.querySelector('.taro-model__cancel').onclick = () => { window.__cancelClicks++; hide(); };
      setTimeout(() => { el.style.opacity = '1'; }, 0);
    };
    window.__showOtherErrorModal = () => {
      const el = document.createElement('div');
      el.className = 'taro__modal other-error-test';
      el.style.opacity = '1';
      el.innerHTML = '<div class="taro-modal__content"><div class="taro-modal__title">错误</div><div class="taro-modal__text">请求失败</div><div class="taro-modal__foot"><div class="taro-model__btn taro-model__confirm">重试</div></div></div>';
      el.querySelector('.taro-model__confirm').onclick = () => { window.__otherRetryClicks++; el.remove(); };
      document.body.append(el);
    };
  });
  await reconnectPage.evaluate(() => window.__showOtherErrorModal());
  await reconnectPage.waitForTimeout(80);
  assert.equal(await reconnectPage.evaluate(() => window.__otherRetryClicks), 0, 'unrelated error modals must never be auto-clicked');
  await reconnectPage.evaluate(() => document.querySelector('.other-error-test')?.remove());
  await reconnectPage.evaluate(() => window.__showTaroDisconnectModal());
  await reconnectPage.waitForFunction(() => window.__retryClicks === 1, null, { timeout: 2000 });
  assert.equal(await reconnectPage.locator('.rev-top .spelling').textContent(), 'serendipity', 'auto-reconnect must preserve the current word');
  // Wait for Taro's 200ms hide animation to finish, then simulate a 2nd immediate disconnect (backoff = 2000ms).
  await reconnectPage.waitForFunction(() => document.querySelector('.disconnect-test')?.style.display === 'none');
  await reconnectPage.evaluate(() => window.__showTaroDisconnectModal());
  await reconnectPage.waitForTimeout(180);
  assert.equal(await reconnectPage.evaluate(() => window.__retryClicks), 1, 'second consecutive disconnect must wait for backoff instead of tight-looping');
  // Clicking Cancel during backoff must cancel the pending auto-retry and leave retry count unchanged.
  await reconnectPage.locator('.disconnect-test .taro-model__cancel').click();
  assert.equal(await reconnectPage.evaluate(() => window.__cancelClicks), 1);
  await reconnectPage.waitForFunction(() => document.querySelector('.disconnect-test')?.style.display === 'none');
  // Disabling autoReconnect must release the Web Lock and prevent auto-clicks.
  await change(reconnectPage, { autoReconnect: false });
  assert.equal(await reconnectPage.getAttribute('html', 'data-mm-auto-reconnect'), 'false');
  await reconnectPage.waitForFunction(async () => !(await navigator.locks.query()).held.some((lock) => lock.name.startsWith('mm-study-keepalive-')));
  await reconnectPage.evaluate(() => window.__showTaroDisconnectModal());
  await reconnectPage.waitForTimeout(120);
  assert.equal(await reconnectPage.evaluate(() => window.__retryClicks), 1, 'disabled autoReconnect must not click disconnect modal');
  // Re-enabling autoReconnect must re-acquire the lock and immediately recover the sitting disconnect modal.
  await change(reconnectPage, { autoReconnect: true });
  await reconnectPage.waitForFunction(() => window.__retryClicks === 2, null, { timeout: 2000 });
  await reconnectPage.waitForFunction(async () => (await navigator.locks.query()).held.some((lock) => lock.name.startsWith('mm-study-keepalive-')));
  // After a reconnect, MaiMemo may reuse the exact same .taro__modal to show "错误 / 无效的参数 / 重试" (showCancel: false)
  // when submitting the pre-disconnect word. Must auto-recover immediately (independent of disconnect backoff),
  // roll back the rejected traffic-light selection and session hard-word entry, and show the resync pill.
  await reconnectPage.waitForFunction(() => document.querySelector('.disconnect-test')?.style.display === 'none');
  await reveal(reconnectPage);
  await reconnectPage.evaluate(() => {
    window.__staleParamClicks = 0;
    window.__showStaleParamModal = ({ showCancel = false } = {}) => {
      const el = document.querySelector('.taro__modal.disconnect-test');
      for (const timer of window.__hideTimers.splice(0)) clearTimeout(timer);
      el.querySelector('.taro-modal__title').textContent = '错误';
      el.querySelector('.taro-modal__text').textContent = '无效的参数';
      const cancel = el.querySelector('.taro-model__cancel');
      cancel.style.display = showCancel ? 'block' : 'none';
      const confirm = el.querySelector('.taro-model__confirm');
      confirm.textContent = '重试';
      el.style.display = 'block';
      const hide = () => {
        window.__hideTimers.push(setTimeout(() => {
          el.style.opacity = '0';
          window.__hideTimers.push(setTimeout(() => { el.style.display = 'none'; }, 200));
        }, 0));
      };
      confirm.onclick = () => { window.__staleParamClicks++; hide(); window.__fixture.recall(); };
      setTimeout(() => { el.style.opacity = '1'; }, 0);
    };
    // Simulate clicking forget where the server rejects the submission with "无效的参数" instead of advancing.
    // Capture on .rev-resp-btns runs after document-capture listeners (page/session) and before the fixture's recall().
    const respBtns = document.querySelector('.rev-resp-btns');
    respBtns.addEventListener('click', (e) => { e.stopPropagation(); }, { capture: true, once: true });
    document.querySelector('[data-mm-action="forget"]').click();
  });
  await frames(reconnectPage);
  assert.equal(await reconnectPage.locator('[data-mm-selected="true"]').count(), 1, 'pre-error click highlights selection');
  assert.equal(await reconnectPage.locator('#mm-session-toggle .mm-session-badge').textContent(), '1', 'pre-error forget increments hard-words badge');
  // Modal with a visible cancel button must NOT be treated as MaiMemo's single-button stale-param error.
  await reconnectPage.evaluate(() => window.__showStaleParamModal({ showCancel: true }));
  await reconnectPage.waitForTimeout(120);
  assert.equal(await reconnectPage.evaluate(() => window.__staleParamClicks), 0, 'error modal with visible cancel button must not be auto-clicked');
  // Single-button "错误 / 无效的参数 / 重试" modal must recover immediately and roll back rejected state.
  await reconnectPage.evaluate(() => window.__showStaleParamModal({ showCancel: false }));
  await reconnectPage.waitForFunction(() => window.__staleParamClicks === 1, null, { timeout: 2000 });
  await frames(reconnectPage);
  assert.equal(await reconnectPage.locator('[data-mm-selected="true"]').count(), 0, 'rejected traffic-light selection must be cleared on resync');
  assert.equal(await reconnectPage.locator('#mm-session-toggle .mm-session-badge').isVisible(), false, 'rejected forget must be rolled back from session hard words');
  assert.equal(await reconnectPage.locator('#mm-resync-pill').isVisible(), true, 'resync pill must inform the user');
  // Second consecutive "无效的参数" modal must wait for backoff (1500ms) instead of tight-looping.
  await reconnectPage.waitForFunction(() => document.querySelector('.disconnect-test')?.style.display === 'none');
  await reconnectPage.evaluate(() => window.__showStaleParamModal({ showCancel: false }));
  await reconnectPage.waitForTimeout(180);
  assert.equal(await reconnectPage.evaluate(() => window.__staleParamClicks), 1, 'second consecutive stale-param error must wait for backoff');
  // Mini-window handoff ("请到新窗口查看") must release lock and never auto-reconnect.
  await reconnectPage.evaluate(() => {
    document.body.innerHTML = '请到新窗口查看';
    window.__showTaroDisconnectModal();
  });
  await reconnectPage.waitForTimeout(150);
  assert.equal(await reconnectPage.evaluate(() => window.__retryClicks), 2, 'mini-window handoff page must never auto-reconnect');
  await reconnectPage.waitForFunction(async () => !(await navigator.locks.query()).held.some((lock) => lock.name.startsWith('mm-study-keepalive-')));
  await idle(reconnectPage);
  await reconnectPage.close();
  console.log('auto-reconnect: immediate retry, stale-param recovery + rollback, backoff, user cancel, unrelated modal safety, opt-out, mini-window safety and Web Lock passed');

  assert.deepEqual(errors, [], 'browser pages must not report uncaught errors');
  console.log(`All browser smoke tests passed with ${apiNamespace} API (locally fulfilled fixtures, no real study submissions).`);
} finally { await browser.close(); }
