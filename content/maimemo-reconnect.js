(() => {
  'use strict';

  const config = globalThis.MaimemoSettings;
  const engine = globalThis.MaimemoReconnectEngine;
  if (!config || !engine) return;

  const isApp = location.hostname === 'tc-apis.maimemo.com';
  const isWrapper = location.hostname === 'www.maimemo.com';
  if (!isApp && !isWrapper) return;

  const controller = engine.createController();
  const tabLockToken = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

  let settings;
  let scheduled = false;
  let retryTimer;
  let inFlightTimer;
  let inFlight = false;
  let syntheticClick = false;
  let lastSeenModalVisible = false;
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

  function findDisconnectModal() {
    for (const modal of document.querySelectorAll('.taro__modal')) {
      if (!isModalVisible(modal)) continue;
      const title = modal.querySelector('.taro-modal__title')?.textContent?.trim();
      const text = modal.querySelector('.taro-modal__text')?.textContent?.trim() || '';
      const confirm = modal.querySelector('.taro-model__confirm, .taro-modal__confirm');
      const confirmText = confirm?.textContent?.trim();
      if (title === '连接中断' && text.includes('连接断开') && confirm
        && confirmText === '重试' && getComputedStyle(confirm).display !== 'none') {
        const cancel = modal.querySelector('.taro-model__cancel, .taro-modal__cancel');
        return { modal, confirm, cancel };
      }
    }
    return null;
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
  }

  function executeRetry() {
    retryTimer = undefined;
    if (!settings?.autoReconnect || !isAppActive()) return;
    const found = findDisconnectModal();
    if (!found) {
      if (lastSeenModalVisible) {
        lastSeenModalVisible = false;
        controller.onModalGone({ now: Date.now() });
      }
      return;
    }
    controller.onRetryDispatched({ now: Date.now(), hidden: Boolean(document.hidden) });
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
      checkModal();
    }, 260);
  }

  function checkModal() {
    if (!isApp) return;
    if (!settings?.autoReconnect || !isAppActive()) {
      clearTimers();
      return;
    }
    const found = findDisconnectModal();
    if (!found) {
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      if (inFlight || lastSeenModalVisible) {
        window.clearTimeout(inFlightTimer);
        inFlightTimer = undefined;
        inFlight = false;
        lastSeenModalVisible = false;
        controller.onModalGone({ now: Date.now() });
      }
      return;
    }

    lastSeenModalVisible = true;
    if (inFlight || retryTimer !== undefined) return;

    const decision = controller.onModalDetected({
      now: Date.now(),
      online: navigator.onLine !== false,
      hidden: Boolean(document.hidden)
    });
    if (decision.action !== 'retry') return;

    if (decision.delayMs <= 0) {
      executeRetry();
    } else {
      retryTimer = window.setTimeout(executeRetry, decision.delayMs);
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
      lastSeenModalVisible = false;
      controller.resetAll();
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
      const modal = event.target.closest('.taro__modal');
      if (!modal) return;
      const title = modal.querySelector('.taro-modal__title')?.textContent?.trim();
      if (title !== '连接中断') return;
      if (event.target.closest('.taro-model__cancel, .taro-modal__cancel')) {
        clearTimers();
        controller.onUserCancel();
        return;
      }
      if (event.target.closest('.taro-model__confirm, .taro-modal__confirm')) {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
        controller.onUserRetry({ now: Date.now() });
        inFlight = true;
        window.clearTimeout(inFlightTimer);
        inFlightTimer = window.setTimeout(() => {
          inFlightTimer = undefined;
          inFlight = false;
          checkModal();
        }, 260);
      }
    }, true);

    window.addEventListener('online', () => {
      if (!settings?.autoReconnect) return;
      controller.onOnline();
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
      checkModal();
    });

    document.addEventListener('visibilitychange', () => {
      if (!settings?.autoReconnect || document.hidden) return;
      const resumed = controller.onVisible();
      if (resumed) {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
        checkModal();
      }
    });
  }

  const observer = new MutationObserver((records) => {
    if (!settings) return;
    if (records.some((record) => {
      const node = record.target instanceof Element ? record.target : record.target.parentElement;
      if (node?.closest('.mm-liquid-mount, #mm-typing-display, #mm-session-panel, #mm-confirm-pill, #mm-session-toggle')) return false;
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

  window.addEventListener('hashchange', schedule);
  window.addEventListener('popstate', schedule);
  window.addEventListener('pageshow', schedule);
  window.addEventListener('pagehide', () => {
    clearTimers();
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
    getState: () => controller.getState()
  });
})();
