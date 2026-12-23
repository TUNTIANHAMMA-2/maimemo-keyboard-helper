(() => {
  'use strict';

  const DEFAULT_BACKOFF_MS = Object.freeze([0, 2000, 4000, 8000, 15000]);
  const DEFAULT_HEALTHY_RESET_MS = 15000;
  const DEFAULT_MAX_BACKGROUND_ATTEMPTS = 3;

  function createController(options = {}) {
    const backoffMs = Array.isArray(options.backoffMs) && options.backoffMs.length
      ? options.backoffMs.slice()
      : DEFAULT_BACKOFF_MS;
    const maxAttempts = Number.isInteger(options.maxAttempts) && options.maxAttempts > 0
      ? options.maxAttempts
      : backoffMs.length;
    const healthyResetMs = Number.isFinite(options.healthyResetMs) && options.healthyResetMs >= 0
      ? options.healthyResetMs
      : DEFAULT_HEALTHY_RESET_MS;
    const maxBackgroundAttempts = Number.isInteger(options.maxBackgroundAttempts) && options.maxBackgroundAttempts >= 0
      ? options.maxBackgroundAttempts
      : DEFAULT_MAX_BACKGROUND_ATTEMPTS;

    let attempts = 0;
    let backgroundAttempts = 0;
    let lastAttemptAt = null;
    let healthySince = null;
    let dismissedByUser = false;
    let waitingOnline = false;
    let waitingVisible = false;
    let exhausted = false;

    function resetEpisode() {
      attempts = 0;
      lastAttemptAt = null;
      exhausted = false;
    }

    function onModalDetected({ now, online = true, hidden = false } = {}) {
      const ts = typeof now === 'number' ? now : Date.now();
      if (healthySince !== null && ts - healthySince >= healthyResetMs) {
        resetEpisode();
      }
      healthySince = null;

      if (dismissedByUser) {
        return { action: 'skip', reason: 'user-cancelled' };
      }
      if (!online) {
        waitingOnline = true;
        return { action: 'wait', reason: 'offline' };
      }
      waitingOnline = false;

      if (hidden && backgroundAttempts >= maxBackgroundAttempts) {
        waitingVisible = true;
        return { action: 'wait', reason: 'background-limit' };
      }
      waitingVisible = false;

      if (attempts >= maxAttempts) {
        exhausted = true;
        return { action: 'stop', reason: 'max-attempts' };
      }

      const delayMs = backoffMs[Math.min(attempts, backoffMs.length - 1)];
      return { action: 'retry', delayMs, attempt: attempts + 1 };
    }

    function onRetryDispatched({ now, hidden = false } = {}) {
      const ts = typeof now === 'number' ? now : Date.now();
      attempts += 1;
      if (hidden) backgroundAttempts += 1;
      lastAttemptAt = ts;
      if (attempts >= maxAttempts) exhausted = true;
    }

    function onModalGone({ now } = {}) {
      const ts = typeof now === 'number' ? now : Date.now();
      dismissedByUser = false;
      if (lastAttemptAt !== null && healthySince === null) {
        healthySince = ts;
      }
    }

    function onUserCancel() {
      dismissedByUser = true;
    }

    function onUserRetry({ now } = {}) {
      const ts = typeof now === 'number' ? now : Date.now();
      dismissedByUser = false;
      healthySince = null;
      resetEpisode();
      lastAttemptAt = ts;
    }

    function onOnline() {
      const shouldResume = waitingOnline || exhausted;
      waitingOnline = false;
      dismissedByUser = false;
      healthySince = null;
      resetEpisode();
      return shouldResume;
    }

    function onVisible() {
      const shouldResume = waitingVisible || exhausted;
      backgroundAttempts = 0;
      waitingVisible = false;
      if (shouldResume) {
        healthySince = null;
        resetEpisode();
      }
      return shouldResume;
    }

    function resetAll() {
      resetEpisode();
      backgroundAttempts = 0;
      healthySince = null;
      dismissedByUser = false;
      waitingOnline = false;
      waitingVisible = false;
    }

    function getState() {
      return {
        attempts,
        backgroundAttempts,
        lastAttemptAt,
        healthySince,
        dismissedByUser,
        waitingOnline,
        waitingVisible,
        exhausted
      };
    }

    return Object.freeze({
      onModalDetected,
      onRetryDispatched,
      onModalGone,
      onUserCancel,
      onUserRetry,
      onOnline,
      onVisible,
      resetAll,
      getState
    });
  }

  globalThis.MaimemoReconnectEngine = Object.freeze({
    DEFAULT_BACKOFF_MS,
    DEFAULT_HEALTHY_RESET_MS,
    DEFAULT_MAX_BACKGROUND_ATTEMPTS,
    createController
  });
})();
