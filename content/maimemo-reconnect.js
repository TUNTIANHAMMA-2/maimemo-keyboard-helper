(() => {
  'use strict';

  const config = globalThis.MaimemoSettings;
  const engine = globalThis.MaimemoReconnectEngine;
  if (!config || !engine) return;

  const isApp = location.hostname === 'tc-apis.maimemo.com';
  const isWrapper = location.hostname === 'www.maimemo.com';
  if (!isApp && !isWrapper) return;

  const controllers = {
    disconnect: engine.createController(),
    'stale-param': engine.createController({
      backoffMs: [0, 1500, 3000],
      maxAttempts: 3,
      maxBackgroundAttempts: 1
    })
  };
  const tabLockToken = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

  let settings;
  let scheduled = false;
  let retryTimer;
  let inFlightTimer;
  let resyncPillTimer;
  let resyncPill = null;
  let inFlight = false;
  let syntheticClick = false;
  let activeKind = null;
  let lastSeenKind = null;
  let releaseLock = null;
  let lockRequestId = 0;

  function setAttribute(node, name, value) {
    if (node && node.getAttribute(name) !== value) node.setAttribute(name, value);
  }

  function hasStudyFrame() {
    return [...document.querySelectorAll('iframe')].some((frame) => {
      try {
        const url = new URL(frame.getAttribute('src'), location.href);
        return url.origin === 'https://tc-apis.maimemo.com' && url.pathname.startsWith('/webstudy/');
      } catch {
        return false;
      }
    });
  }

  function isAppActive() {
    if (!document.body) return false;
    if (location.hash.split('?')[0].startsWith('#/pages/login')) return false;
    // MaiMemo replaces document.body when switching to mini-window mode ("请到新窗口查看").
    return Boolean(document.querySelector('#app .taro_router, #app .taro_page, .home, .rev-root'));
  }

  function isModalVisible(modal) {
    if (!modal || !modal.isConnected || modal.closest('[hidden], [aria-hidden="true"]')) return false;
    // Taro initializes modals at inline opacity "0" and flips to "1" on the next tick, then back to "0" on hide().
    if (modal.style.opacity === '0') return false;
    const style = getComputedStyle(modal);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  function isHiddenControl(node) {
    if (!node) return true;
    const style = getComputedStyle(node);
    return style.display === 'none' || style.visibility === 'hidden';
  }

  function classifyModal(modal) {
    if (!modal) return null;
    const title = modal.querySelector('.taro-modal__title')?.textContent?.trim();
    const text = modal.querySelector('.taro-modal__text')?.textContent?.trim() || '';
    const confirm = modal.querySelector('.taro-model__confirm, .taro-modal__confirm');
    const confirmText = confirm?.textContent?.trim();
    if (!confirm || confirmText !== '重试' || isHiddenControl(confirm)) return null;
    const cancel = modal.querySelector('.taro-model__cancel, .taro-modal__cancel');
    if (title === '连接中断' && text.includes('连接断开')) {
      return { kind: 'disconnect', modal, confirm, cancel };
    }
    // After a WebSocket reconnect, MaiMemo runs WEBSTUDY_INIT_STUDY without WEBSTUDY_GET_WORD.
    // Submitting the pre-disconnect word returns server error "无效的参数" in a single-button modal
    // whose "重试" handler only re-fetches the current word via WEBSTUDY_GET_WORD.
    if (title === '错误' && text === '无效的参数' && isHiddenControl(cancel)) {
      return { kind: 'stale-param', modal, confirm, cancel: null };
    }
    return null;
  }

  function findRecoverableModal() {
    let staleMatch = null;
    for (const modal of document.querySelectorAll('.taro__modal')) {
      if (!isModalVisible(modal)) continue;
      const match = classifyModal(modal);
      if (!match) continue;
      if (match.kind === 'disconnect') return match;
      if (!staleMatch) staleMatch = match;
    }
    return staleMatch;
  }

  function hideResyncPill() {
    window.clearTimeout(resyncPillTimer);
    resyncPillTimer = undefined;
    resyncPill?.remove();
  }

  function showResyncPill() {
    if (!isApp || typeof document.createElement !== 'function') return;
    const host = [...document.querySelectorAll('.rev-root')].find((node) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    });
    if (!host) return;
    if (!resyncPill) {
      resyncPill = document.createElement('div');
      resyncPill.id = 'mm-resync-pill';
      resyncPill.setAttribute('role', 'status');
      resyncPill.setAttribute('aria-live', 'polite');
    }
    resyncPill.textContent = '连接已重新同步，请重新评判当前词';
    if (resyncPill.parentElement !== host) host.append(resyncPill);
    window.clearTimeout(resyncPillTimer);
    resyncPillTimer = window.setTimeout(hideResyncPill, 2600);
  }

  function rollbackRejectedFeedback() {
    globalThis.MaimemoPage?.clearWordFeedback();
    globalThis.MaimemoSession?.rollbackFeedback();
  }

  function syncKeepaliveLock(shouldHold) {
    const locks = navigator.locks;
    if (!locks || typeof locks.request !== 'function') return;
    if (!shouldHold) {
      lockRequestId += 1;
      if (releaseLock) {
        const release = releaseLock;
        releaseLock = null;
        release();
      }
      return;
    }
    if (releaseLock) return;
    const id = ++lockRequestId;
    locks.request(`mm-study-keepalive-${tabLockToken}-${id}`, { mode: 'exclusive' }, () => new Promise((resolve) => {
      if (id !== lockRequestId) {
        resolve();
        return;
      }
      releaseLock = resolve;
    })).catch(() => {
      // Ignore environments where Web Locks are restricted.
    });
  }

  function clearTimers() {
    window.clearTimeout(retryTimer);
    retryTimer = undefined;
    window.clearTimeout(inFlightTimer);
    inFlightTimer = undefined;
    inFlight = false;
    activeKind = null;
  }

  function executeRetry(expectedKind) {
    retryTimer = undefined;
    if (!settings?.autoReconnect || !isAppActive()) return;
    const found = findRecoverableModal();
    if (!found) {
      if (lastSeenKind) {
        const prev = lastSeenKind;
        lastSeenKind = null;
        activeKind = null;
        controllers[prev].onModalGone({ now: Date.now() });
      }
      return;
    }
    if (expectedKind && found.kind !== expectedKind) {
      activeKind = null;
      checkModal();
      return;
    }
    const kind = found.kind;
    controllers[kind].onRetryDispatched({ now: Date.now(), hidden: Boolean(document.hidden) });
    if (kind === 'stale-param') {
      rollbackRejectedFeedback();
      showResyncPill();
    }
    activeKind = kind;
    inFlight = true;
    syntheticClick = true;
    try {
      found.confirm.click();
    } finally {
      syntheticClick = false;
    }
    window.clearTimeout(inFlightTimer);
    // Taro's Modal.hide() takes 200ms; re-check afterward in case a synchronous failure immediately re-opened it.
    inFlightTimer = window.setTimeout(() => {
      inFlightTimer = undefined;
      inFlight = false;
      activeKind = null;
      checkModal();
    }, 260);
  }

  function checkModal() {
    if (!isApp) return;
    if (!settings?.autoReconnect || !isAppActive()) {
      clearTimers();
      return;
    }
    const found = findRecoverableModal();
    if (!found) {
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
        activeKind = null;
      }
      if (inFlight || lastSeenKind) {
        window.clearTimeout(inFlightTimer);
        inFlightTimer = undefined;
        inFlight = false;
        activeKind = null;
        if (lastSeenKind) {
          const prev = lastSeenKind;
          lastSeenKind = null;
          controllers[prev].onModalGone({ now: Date.now() });
        }
      }
      return;
    }

    if (lastSeenKind && lastSeenKind !== found.kind) {
      controllers[lastSeenKind].onModalGone({ now: Date.now() });
      clearTimers();
    }
    lastSeenKind = found.kind;
    if ((inFlight || retryTimer !== undefined) && activeKind === found.kind) return;

    const decision = controllers[found.kind].onModalDetected({
      now: Date.now(),
      online: navigator.onLine !== false,
      hidden: Boolean(document.hidden)
    });
    if (decision.action !== 'retry') return;

    activeKind = found.kind;
    if (decision.delayMs <= 0) {
      executeRetry(found.kind);
    } else {
      retryTimer = window.setTimeout(() => executeRetry(found.kind), decision.delayMs);
    }
  }

  function refresh() {
    scheduled = false;
    if (!settings || !document.documentElement) return;
    const enabled = Boolean(settings.autoReconnect);
    setAttribute(document.documentElement, 'data-mm-auto-reconnect', String(enabled));
    const active = enabled && (isApp ? isAppActive() : hasStudyFrame());
    syncKeepaliveLock(active);
    if (!enabled) {
      clearTimers();
      hideResyncPill();
      lastSeenKind = null;
      controllers.disconnect.resetAll();
      controllers['stale-param'].resetAll();
      return;
    }
    if (isApp) checkModal();
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    // Use microtasks rather than requestAnimationFrame so background-tab disconnects still recover promptly.
    queueMicrotask(refresh);
  }

  if (isApp) {
    document.addEventListener('click', (event) => {
      if (syntheticClick || !(event.target instanceof Element)) return;
      if (event.target.closest('.rev-resp-btns .reset-button, #mm-traffic-controls [data-mm-action], .rev-recall-mask, .rev-recall-mask-partial')) {
        hideResyncPill();
      }
      const modal = event.target.closest('.taro__modal');
      if (!modal) return;
      const match = classifyModal(modal);
      if (!match) return;
      const controller = controllers[match.kind];
      if (event.target.closest('.taro-model__cancel, .taro-modal__cancel')) {
        clearTimers();
        controller.onUserCancel();
        return;
      }
      if (event.target.closest('.taro-model__confirm, .taro-modal__confirm')) {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
        controller.onUserRetry({ now: Date.now() });
        if (match.kind === 'stale-param') {
          rollbackRejectedFeedback();
        }
        activeKind = match.kind;
        inFlight = true;
        window.clearTimeout(inFlightTimer);
        inFlightTimer = window.setTimeout(() => {
          inFlightTimer = undefined;
          inFlight = false;
          activeKind = null;
          checkModal();
        }, 260);
      }
    }, true);

    window.addEventListener('online', () => {
      if (!settings?.autoReconnect) return;
      controllers.disconnect.onOnline();
      controllers['stale-param'].onOnline();
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
      activeKind = null;
      checkModal();
    });

    document.addEventListener('visibilitychange', () => {
      if (!settings?.autoReconnect || document.hidden) return;
      const resumedDisconnect = controllers.disconnect.onVisible();
      const resumedStale = controllers['stale-param'].onVisible();
      if (resumedDisconnect || resumedStale) {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
        activeKind = null;
        checkModal();
      }
    });
  }

  const observer = new MutationObserver((records) => {
    if (!settings) return;
    if (records.some((record) => {
      const node = record.target instanceof Element ? record.target : record.target.parentElement;
      if (node?.closest('.mm-liquid-mount, #mm-typing-display, #mm-session-panel, #mm-confirm-pill, #mm-resync-pill, #mm-session-toggle')) return false;
      if (isWrapper) return node === document.body || node?.tagName === 'IFRAME' || Boolean(record.addedNodes.length || record.removedNodes.length);
      if (node?.closest('.taro__modal')) return true;
      for (const added of record.addedNodes) {
        if (added instanceof Element && (
          added.matches('.taro__modal, #app, .taro_router, .home, .rev-root')
          || added.querySelector?.('.taro__modal, .taro_router, .home, .rev-root')
        )) {
          return true;
        }
      }
      for (const removed of record.removedNodes) {
        if (removed instanceof Element && (
          removed.matches('.taro__modal, #app, .taro_router, .home, .rev-root')
          || removed.querySelector?.('.taro__modal, .taro_router, .home, .rev-root')
        )) {
          return true;
        }
      }
      return false;
    })) {
      schedule();
    }
  });

  observer.observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'src']
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', schedule, { once: true });
  }

  window.addEventListener('hashchange', () => {
    hideResyncPill();
    schedule();
  });
  window.addEventListener('popstate', schedule);
  window.addEventListener('pageshow', schedule);
  window.addEventListener('pagehide', () => {
    clearTimers();
    hideResyncPill();
    syncKeepaliveLock(false);
  });

  config.watch((next) => {
    settings = next;
    refresh();
  });
  config.read().then((value) => {
    settings = value;
    refresh();
  }).catch(() => {
    settings = config.normalize();
    // A storage failure should not automatically reconnect without the user's saved preference.
    settings.autoReconnect = false;
    refresh();
  });

  globalThis.MaimemoReconnect = Object.freeze({
    refresh,
    getState: () => ({
      ...controllers.disconnect.getState(),
      staleParam: controllers['stale-param'].getState()
    })
  });
})();
