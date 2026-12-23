import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = {};
vm.runInNewContext(readFileSync(new URL('../core/reconnect-engine.js', import.meta.url), 'utf8'), context);
const engine = context.MaimemoReconnectEngine;
const plain = (value) => ({ ...value });

// 1. Exponential backoff and max-attempt cap.
{
  const ctrl = engine.createController();
  let t = 1000;
  for (const [index, expectedDelay] of engine.DEFAULT_BACKOFF_MS.entries()) {
    const decision = ctrl.onModalDetected({ now: t, online: true, hidden: false });
    assert.deepEqual(plain(decision), { action: 'retry', delayMs: expectedDelay, attempt: index + 1 });
    ctrl.onRetryDispatched({ now: t + expectedDelay, hidden: false });
    ctrl.onModalGone({ now: t + expectedDelay + 5 });
    t += expectedDelay + 300;
  }
  const stopped = ctrl.onModalDetected({ now: t, online: true, hidden: false });
  assert.deepEqual(plain(stopped), { action: 'stop', reason: 'max-attempts' });
  assert.equal(ctrl.getState().exhausted, true);

  // Staying stuck on the same open modal past healthyResetMs must NOT falsely reset exhausted state.
  const stillStopped = ctrl.onModalDetected({ now: t + engine.DEFAULT_HEALTHY_RESET_MS + 5000, online: true, hidden: false });
  assert.deepEqual(plain(stillStopped), { action: 'stop', reason: 'max-attempts' });
}

// 2. Healthy connection window resets backoff back to immediate retry.
{
  const ctrl = engine.createController();
  assert.equal(ctrl.onModalDetected({ now: 1000 }).delayMs, 0);
  ctrl.onRetryDispatched({ now: 1000 });
  ctrl.onModalGone({ now: 1010 });

  // Quick failure within healthy window advances to attempt 2.
  assert.deepEqual(plain(ctrl.onModalDetected({ now: 2000 })), { action: 'retry', delayMs: 2000, attempt: 2 });
  ctrl.onRetryDispatched({ now: 4000 });
  ctrl.onModalGone({ now: 4010 });

  // Staying healthy for >= healthyResetMs resets back to attempt 1 (0ms).
  assert.deepEqual(plain(ctrl.onModalDetected({ now: 4010 + engine.DEFAULT_HEALTHY_RESET_MS })), { action: 'retry', delayMs: 0, attempt: 1 });
}

// 3. Offline pauses without burning attempts, and online resumes immediately.
{
  const ctrl = engine.createController();
  assert.deepEqual(plain(ctrl.onModalDetected({ now: 1000, online: false })), { action: 'wait', reason: 'offline' });
  assert.equal(ctrl.getState().attempts, 0);
  assert.equal(ctrl.getState().waitingOnline, true);
  assert.equal(ctrl.onOnline(), true);
  assert.deepEqual(plain(ctrl.onModalDetected({ now: 5000, online: true })), { action: 'retry', delayMs: 0, attempt: 1 });
}

// 4. Hidden background tab caps background retries and resumes when tab becomes visible.
{
  const ctrl = engine.createController();
  let t = 1000;
  for (let i = 0; i < engine.DEFAULT_MAX_BACKGROUND_ATTEMPTS; i++) {
    const d = ctrl.onModalDetected({ now: t, online: true, hidden: true });
    assert.equal(d.action, 'retry');
    assert.equal(d.delayMs, 0);
    ctrl.onRetryDispatched({ now: t, hidden: true });
    ctrl.onModalGone({ now: t + 10 });
    t += engine.DEFAULT_HEALTHY_RESET_MS + 1000;
  }
  assert.deepEqual(plain(ctrl.onModalDetected({ now: t, online: true, hidden: true })), { action: 'wait', reason: 'background-limit' });
  assert.equal(ctrl.onVisible(), true);
  assert.equal(ctrl.getState().backgroundAttempts, 0);
  assert.deepEqual(plain(ctrl.onModalDetected({ now: t + 50, online: true, hidden: false })), { action: 'retry', delayMs: 0, attempt: 1 });
}

// 5. User cancel skips current modal until it disappears; future modals work again.
{
  const ctrl = engine.createController();
  ctrl.onUserCancel();
  assert.deepEqual(plain(ctrl.onModalDetected({ now: 1000 })), { action: 'skip', reason: 'user-cancelled' });
  ctrl.onModalGone({ now: 1200 });
  assert.deepEqual(plain(ctrl.onModalDetected({ now: 2000 })), { action: 'retry', delayMs: 0, attempt: 1 });
}

// 6. Manual user retry resets exhausted state.
{
  const ctrl = engine.createController({ backoffMs: [0], maxAttempts: 1 });
  assert.equal(ctrl.onModalDetected({ now: 1000 }).action, 'retry');
  ctrl.onRetryDispatched({ now: 1000 });
  ctrl.onModalGone({ now: 1010 });
  assert.equal(ctrl.onModalDetected({ now: 1200 }).action, 'stop');
  ctrl.onUserRetry({ now: 2000 });
  ctrl.onModalGone({ now: 2010 });
  assert.deepEqual(plain(ctrl.onModalDetected({ now: 2300 })), { action: 'retry', delayMs: 0, attempt: 1 });
}

console.log('reconnect-engine unit tests passed');
