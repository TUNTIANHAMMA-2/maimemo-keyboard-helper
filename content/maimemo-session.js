(() => {
  'use strict';

  const tracker = globalThis.MaimemoSessionTracker;
  if (!tracker) return;
  if (location.hostname !== 'tc-apis.maimemo.com') return;

  const session = tracker.createSession();
  const feedbackDefinitions = [
    { action: 'familiar', labels: ['认识'] },
    { action: 'vague', labels: ['模糊', '不确定'] },
    { action: 'forget', labels: ['忘记', '不认识'] }
  ];

  let toggleButton;
  let badge;
  let panel;
  let statsGrid;
  let breakdownLine;
  let hardHeading;
  let hardList;
  let exportButton;
  let copyButton;
  let clearButton;
  let statusLine;
  let statusTimer;
  let currentRoot = null;
  let syntheticDownloadClick = false;

  function setAttribute(node, name, value) {
    if (node && node.getAttribute(name) !== value) node.setAttribute(name, value);
  }

  function available(node) {
    if (!node || node.closest('[hidden], [aria-hidden="true"]')) return false;
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
      && !node.disabled && !(node.hasAttribute('disabled') && node.getAttribute('disabled') !== 'false')
      && node.getAttribute('aria-disabled') !== 'true';
  }

  function isStudyRoute() {
    return location.hash.split('?')[0] === '#/pages/home/index';
  }

  function findActiveRoot(candidate) {
    if (candidate && candidate.isConnected && available(candidate)) return candidate;
    if (!isStudyRoute()) return null;
    return [...document.querySelectorAll('.rev-root')].find(available) || null;
  }

  function isMasked(activeRoot) {
    return Boolean(activeRoot && [...activeRoot.querySelectorAll('.rev-recall-mask, .rev-recall-mask-partial')].some(available));
  }

  function readPhonetic(activeRoot) {
    const container = activeRoot?.querySelector('.rev-top > .phonetic');
    if (!container) return '';
    const accent = container.querySelector('.accent')?.textContent?.trim() || '';
    const symbol = container.querySelector('.phonetic')?.textContent?.trim() || '';
    if (accent || symbol) return [accent, symbol].filter(Boolean).join(' ');
    return container.textContent.replace(/\s+/g, ' ').trim();
  }

  function readWordSnapshot(activeRoot) {
    const root = findActiveRoot(activeRoot);
    if (!root) return null;
    const word = root.querySelector('.rev-top .spelling')?.textContent?.trim() || '';
    if (!word) return null;
    const progress = root.querySelector('.rev-top-stats > taro-text-core:nth-of-type(2)')?.textContent?.trim() || '';
    const wordKey = progress ? `${progress}\u0000${word}` : word;
    const definition = root.querySelector('.rev-top .interp-text')?.textContent?.trim() || '';
    const firstPhrase = root.querySelector('.rev-scroller .phrase-root');
    const example = firstPhrase?.querySelector('.phrase-phrase')?.textContent?.replace(/\s+/g, ' ').trim() || '';
    const exampleTranslation = firstPhrase?.querySelector('.phrase-interpretation')?.textContent?.replace(/\s+/g, ' ').trim() || '';
    return {
      wordKey,
      word,
      phonetic: readPhonetic(root),
      definition,
      example,
      exampleTranslation
    };
  }

  function setStatus(message) {
    if (!statusLine) return;
    window.clearTimeout(statusTimer);
    statusLine.textContent = message;
    if (message) {
      statusTimer = window.setTimeout(() => {
        if (statusLine) statusLine.textContent = '';
      }, 3200);
    }
  }

  function timestampSlug(date = new Date()) {
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
  }

  function exportAnkiCsv() {
    const summary = session.getSummary();
    if (!summary.hardWords.length) return '';
    const csv = tracker.formatAnkiCsv(summary.hardWords);
    const filename = `maimemo-hard-words-${timestampSlug()}.csv`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    (document.body || document.documentElement).append(link);
    syntheticDownloadClick = true;
    try {
      link.click();
    } finally {
      syntheticDownloadClick = false;
    }
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`已导出 ${summary.hardWords.length} 个难词（Anki CSV）`);
    return csv;
  }

  async function copyHardWords() {
    const summary = session.getSummary();
    if (!summary.hardWords.length) return;
    const text = tracker.formatPlainText(summary.hardWords);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error('Clipboard API unavailable');
      }
      setStatus(`已复制 ${summary.hardWords.length} 个难词到剪贴板`);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      (document.body || document.documentElement).append(area);
      area.select();
      const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
      area.remove();
      setStatus(copied ? `已复制 ${summary.hardWords.length} 个难词到剪贴板` : '复制失败，请使用导出 Anki CSV');
    }
  }

  function createIconSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ['M5 4h11a3 3 0 0 1 3 3v13H7a2 2 0 0 1-2-2V4z', 'M9 9h6', 'M9 13h6', 'M9 17h4']) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  function ensureToggleButton() {
    if (!toggleButton) {
      toggleButton = document.createElement('button');
      toggleButton.type = 'button';
      toggleButton.id = 'mm-session-toggle';
      toggleButton.setAttribute('aria-haspopup', 'dialog');
      toggleButton.setAttribute('aria-expanded', 'false');
      toggleButton.setAttribute('aria-controls', 'mm-session-panel');
      badge = document.createElement('span');
      badge.className = 'mm-session-badge';
      badge.hidden = true;
      toggleButton.append(createIconSvg(), badge);
      toggleButton.addEventListener('click', (event) => {
        event.stopPropagation();
        togglePanel();
      });
    }
    return toggleButton;
  }

  function ensurePanel(activeRoot) {
    if (!panel) {
      panel = document.createElement('section');
      panel.id = 'mm-session-panel';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', '本次学习汇总与难词本');
      panel.hidden = true;
      panel.addEventListener('click', (event) => event.stopPropagation());

      const header = document.createElement('header');
      header.className = 'mm-session-header';
      const title = document.createElement('h2');
      title.textContent = '本次学习汇总';
      const closeButton = document.createElement('button');
      closeButton.type = 'button';
      closeButton.className = 'mm-session-close';
      closeButton.textContent = '×';
      closeButton.setAttribute('aria-label', '关闭本次学习汇总');
      closeButton.addEventListener('click', () => closePanel());
      header.append(title, closeButton);

      statsGrid = document.createElement('div');
      statsGrid.className = 'mm-session-metrics';
      breakdownLine = document.createElement('p');
      breakdownLine.className = 'mm-session-breakdown';

      const listHeader = document.createElement('div');
      listHeader.className = 'mm-session-section-title';
      hardHeading = document.createElement('h3');
      hardHeading.textContent = '本次难词本 (0)';
      listHeader.append(hardHeading);

      hardList = document.createElement('div');
      hardList.className = 'mm-session-list';

      const actions = document.createElement('div');
      actions.className = 'mm-session-actions';
      exportButton = document.createElement('button');
      exportButton.type = 'button';
      exportButton.id = 'mm-export-anki';
      exportButton.className = 'mm-session-primary';
      exportButton.textContent = '导出 Anki CSV';
      exportButton.addEventListener('click', () => exportAnkiCsv());

      copyButton = document.createElement('button');
      copyButton.type = 'button';
      copyButton.id = 'mm-copy-hard-words';
      copyButton.textContent = '复制词表';
      copyButton.addEventListener('click', () => copyHardWords());

      clearButton = document.createElement('button');
      clearButton.type = 'button';
      clearButton.id = 'mm-clear-session';
      clearButton.textContent = '清空';
      clearButton.addEventListener('click', () => {
        session.reset();
        render();
        setStatus('已清空本次会话记录');
      });
      actions.append(exportButton, copyButton, clearButton);

      statusLine = document.createElement('p');
      statusLine.className = 'mm-session-status';
      statusLine.setAttribute('role', 'status');
      statusLine.setAttribute('aria-live', 'polite');

      panel.append(header, statsGrid, breakdownLine, listHeader, hardList, actions, statusLine);
    }
    if (activeRoot && panel.parentElement !== activeRoot) {
      activeRoot.append(panel);
    }
    return panel;
  }

  function renderMetric(label, value) {
    const card = document.createElement('div');
    card.className = 'mm-session-metric';
    const val = document.createElement('strong');
    val.textContent = value;
    const text = document.createElement('span');
    text.textContent = label;
    card.append(val, text);
    return card;
  }

  function render() {
    const summary = session.getSummary();
    if (toggleButton && badge) {
      const count = summary.hardWordCount;
      badge.hidden = count === 0;
      const badgeText = count > 99 ? '99+' : String(count);
      if (badge.textContent !== badgeText) badge.textContent = badgeText;
      const open = Boolean(panel && !panel.hidden);
      setAttribute(toggleButton, 'aria-expanded', String(open));
      setAttribute(toggleButton, 'data-mm-active', String(open));
      const label = count > 0
        ? `本次学习汇总 · ${count} 个难词（可导出 Anki CSV）`
        : '本次学习汇总与难词本';
      setAttribute(toggleButton, 'aria-label', label);
      setAttribute(toggleButton, 'title', label);
    }
    if (!panel || panel.hidden) return;

    statsGrid.replaceChildren(
      renderMetric('已复习', `${summary.totalReviews} 词`),
      renderMetric('认识率', summary.knownRate !== null ? `${summary.knownRate}%` : '—'),
      renderMetric('平均耗时', summary.avgSeconds !== null ? `${summary.avgSeconds}s` : '—')
    );

    const parts = [
      `认识 ${summary.counts.familiar}`,
      `模糊 ${summary.counts.vague}`,
      `忘记 ${summary.counts.forget}`,
      `熟知 ${summary.counts.wellFamiliar}`
    ];
    if (summary.typedTotal > 0 && summary.typedCleanRate !== null) {
      parts.push(`一次拼对 ${summary.typedCleanRate}%`);
    }
    breakdownLine.textContent = parts.join(' · ');

    hardHeading.textContent = `本次难词本 (${summary.hardWordCount})`;
    if (!summary.hardWords.length) {
      const empty = document.createElement('p');
      empty.className = 'mm-session-empty';
      empty.textContent = '本次暂无难词，点“忘记”或拼写出错的词会自动收录，可导出为 Anki CSV。';
      hardList.replaceChildren(empty);
    } else {
      const fragment = document.createDocumentFragment();
      for (const item of summary.hardWords) {
        const row = document.createElement('article');
        row.className = 'mm-hard-word';

        const top = document.createElement('div');
        top.className = 'mm-hard-word-head';
        const titleWrap = document.createElement('div');
        titleWrap.className = 'mm-hard-word-title';
        const wordEl = document.createElement('strong');
        wordEl.textContent = item.word;
        titleWrap.append(wordEl);
        if (item.phonetic) {
          const phoneticEl = document.createElement('span');
          phoneticEl.className = 'mm-hard-word-phonetic';
          phoneticEl.textContent = item.phonetic;
          titleWrap.append(phoneticEl);
        }

        const right = document.createElement('div');
        right.className = 'mm-hard-word-meta';
        if (item.forgetCount > 0) {
          const tag = document.createElement('span');
          tag.className = 'mm-hard-tag mm-hard-tag-forget';
          tag.textContent = item.forgetCount > 1 ? `忘记 ×${item.forgetCount}` : '忘记';
          right.append(tag);
        }
        if (item.typingErrorCount > 0) {
          const tag = document.createElement('span');
          tag.className = 'mm-hard-tag mm-hard-tag-typing';
          tag.textContent = item.typingErrorCount > 1 ? `拼错 ×${item.typingErrorCount}` : '拼错';
          right.append(tag);
        }
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'mm-hard-remove';
        removeBtn.textContent = '×';
        removeBtn.setAttribute('aria-label', `从难词本移除 ${item.word}`);
        removeBtn.addEventListener('click', () => {
          session.removeHardWord(item.word);
          render();
        });
        right.append(removeBtn);

        top.append(titleWrap, right);
        row.append(top);

        if (item.definition) {
          const def = document.createElement('p');
          def.className = 'mm-hard-word-def';
          def.textContent = item.definition.replace(/\s*\n+\s*/g, '；');
          row.append(def);
        }
        fragment.append(row);
      }
      hardList.replaceChildren(fragment);
    }

    const hasHardWords = summary.hardWordCount > 0;
    const hasAnyData = hasHardWords || summary.totalReviews > 0;
    exportButton.disabled = !hasHardWords;
    copyButton.disabled = !hasHardWords;
    clearButton.disabled = !hasAnyData;
  }

  function openPanel() {
    const activeRoot = findActiveRoot(currentRoot);
    if (!activeRoot) return;
    ensurePanel(activeRoot);
    panel.hidden = false;
    render();
  }

  function closePanel() {
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    render();
  }

  function togglePanel() {
    if (panel && !panel.hidden) closePanel();
    else openPanel();
  }

  function sync(activeRoot, toolbar) {
    currentRoot = activeRoot || null;
    if (!activeRoot) {
      closePanel();
      return;
    }
    if (toolbar) {
      const btn = ensureToggleButton();
      if (btn.parentElement !== toolbar) toolbar.prepend(btn);
    }
    if (panel && !panel.hidden && panel.parentElement !== activeRoot) {
      activeRoot.append(panel);
    }
    const snapshot = readWordSnapshot(activeRoot);
    if (snapshot) session.onWordEnter(snapshot.wordKey);
    render();
  }

  function refresh() {
    const activeRoot = findActiveRoot(currentRoot);
    const toolbar = activeRoot?.querySelector('#mm-study-toolbar') || null;
    sync(activeRoot, toolbar);
  }

  function rollbackFeedback(activeRoot) {
    const snapshot = readWordSnapshot(activeRoot);
    if (!snapshot) return false;
    const removed = session.rollbackFeedback(snapshot.wordKey);
    if (removed) render();
    return removed;
  }

  function recordTypingError(activeRoot) {
    const snapshot = readWordSnapshot(activeRoot);
    if (!snapshot) return false;
    const recorded = session.recordTypingError(snapshot);
    if (recorded) render();
    return recorded;
  }

  function recordTypingComplete(activeRoot, { hadError = false } = {}) {
    const snapshot = readWordSnapshot(activeRoot);
    if (!snapshot) return false;
    const recorded = session.recordTypingComplete({ ...snapshot, hadError });
    if (recorded) render();
    return recorded;
  }

  function feedbackActionFor(button) {
    const text = button?.textContent?.trim() || '';
    for (const definition of feedbackDefinitions) {
      if (definition.labels.some((label) => text.startsWith(label))) return definition.action;
    }
    return null;
  }

  function feedbackButtonAvailable(activeRoot, button) {
    if (!activeRoot || !button || isMasked(activeRoot)) return false;
    if (button.disabled || button.getAttribute('aria-disabled') === 'true'
      || (button.hasAttribute('disabled') && button.getAttribute('disabled') !== 'false')
      || button.closest('[hidden], [aria-hidden="true"]')) return false;
    for (let node = button; node && node !== activeRoot; node = node.parentElement) {
      const style = getComputedStyle(node);
      if ((!node.matches('.rev-resp-btns') && style.display === 'none') || style.visibility === 'hidden') return false;
    }
    return true;
  }

  // Capture native review feedback (including clicks forwarded by shortcuts and traffic lights).
  document.addEventListener('click', (event) => {
    if (!isStudyRoute() || !(event.target instanceof Element)) return;

    if (!syntheticDownloadClick && panel && !panel.hidden && !event.target.closest('#mm-session-panel, #mm-session-toggle')) {
      closePanel();
    }

    const feedbackButton = event.target.closest('.rev-resp-btns .reset-button');
    if (feedbackButton) {
      const activeRoot = feedbackButton.closest('.rev-root');
      const action = feedbackActionFor(feedbackButton);
      if (activeRoot && action && feedbackButtonAvailable(activeRoot, feedbackButton)) {
        const snapshot = readWordSnapshot(activeRoot);
        if (snapshot) {
          session.recordFeedback({ ...snapshot, action });
          render();
        }
      }
      return;
    }

    const wellFamiliar = event.target.closest('.rev-shortcut:not(#rev-top-menu)');
    if (wellFamiliar) {
      const activeRoot = wellFamiliar.closest('.rev-root');
      if (activeRoot && !isMasked(activeRoot) && available(wellFamiliar) && activeRoot.querySelector('.rev-resp-btns')) {
        const snapshot = readWordSnapshot(activeRoot);
        if (snapshot) {
          session.recordFeedback({ ...snapshot, action: 'wellFamiliar' });
          render();
        }
      }
    }
  }, true);

  const suppressedKeys = new Set();

  document.addEventListener('keydown', (event) => {
    if (!panel || panel.hidden) return;
    if (event.key === 'Escape' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressedKeys.add(event.code || event.key);
      closePanel();
    }
  }, true);

  document.addEventListener('keyup', (event) => {
    if (!suppressedKeys.delete(event.code || event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  window.addEventListener('blur', () => suppressedKeys.clear());

  window.addEventListener('hashchange', () => {
    if (!isStudyRoute()) closePanel();
  });

  globalThis.MaimemoSession = Object.freeze({
    sync,
    refresh,
    rollbackFeedback,
    recordTypingError,
    recordTypingComplete,
    getSummary: () => session.getSummary(),
    exportAnkiCsv,
    openPanel,
    closePanel,
    reset: () => { session.reset(); render(); }
  });
})();
