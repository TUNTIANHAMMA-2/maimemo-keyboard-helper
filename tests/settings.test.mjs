import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

for (const namespace of ['browser', 'chrome']) {
  let stored = { enabled: false, shortcuts: { familiar: 'q', vague: 'w', forget: 'e' } };
  let watcher;
  const context = { [namespace]: { storage: {
    local: {
      get: async () => ({ maimemoKeyboardSettings: stored }),
      set: async (next) => { stored = next.maimemoKeyboardSettings; }
    },
    onChanged: { addListener: (listener) => { watcher = listener; } }
  } } };
  for (const path of ['core/shortcut-utils.js', 'core/settings.js']) {
    vm.runInNewContext(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), context);
  }
  const config = context.MaimemoSettings;
  const old = await config.read();
  assert.equal(old.enabled, false, 'upgrade preserves a disabled keyboard');
  assert.equal(old.shortcuts.familiar, 'Q', 'upgrade preserves custom shortcuts');
  assert.equal(old.autoStart, true);
  assert.equal(old.autoReconnect, true, 'upgraded settings enable autoReconnect by default');
  assert.equal(old.wellFamiliarConfirm, true, 'upgraded settings enable wellFamiliarConfirm by default');
  assert.equal(old.appearance.theme, 'system');
  assert.equal(old.appearance.glass, 'full', 'upgraded settings must explicitly enable the requested glass effect');
  assert.equal(old.typing.enabled, true, 'upgraded settings enable in-place reveal typing by default');
  assert.equal(old.typing.hideWordOnReveal, true, 'upgraded settings hide word on reveal by default');
  await config.update({ typing: { hideWordOnReveal: false } });
  assert.equal(stored.typing.enabled, true, 'partial typing update preserves typing.enabled');
  assert.equal(stored.typing.hideWordOnReveal, false);
  await config.update({ typing: { enabled: false } });
  assert.equal(stored.typing.hideWordOnReveal, false, 'disabling typing preserves hideWordOnReveal preference');
  await config.update({ appearance: { theme: 'dark', hideToasts: false } });
  assert.equal(stored.shortcuts.familiar, 'Q', 'appearance changes preserve keyboard preferences');
  assert.equal(stored.appearance.hideToasts, false);
  await config.update({ enabled: true });
  assert.equal(stored.appearance.theme, 'dark', 'popup keyboard toggle preserves the theme');
  assert.equal(stored.appearance.hideToasts, false);
  await config.update({ shortcuts: { familiar: 'Alt+q' }, autoStart: false, autoReconnect: false, wellFamiliarConfirm: false });
  assert.equal(stored.shortcuts.vague, 'W', 'partial shortcut changes preserve the other keys');
  assert.equal(stored.shortcuts.familiar, 'Alt+Q');
  assert.equal(stored.autoStart, false);
  assert.equal(stored.autoReconnect, false);
  assert.equal(stored.wellFamiliarConfirm, false);
  assert.equal(config.normalize({ appearance: { theme: 'invalid' } }).appearance.theme, 'system');
  assert.equal(config.normalize({ appearance: { glass: 'invalid' } }).appearance.glass, 'full');
  await config.update({ appearance: { glass: 'system' } });
  await config.update({ enabled: true });
  assert.equal(stored.appearance.glass, 'system', 'unrelated updates must preserve the transparency preference');
  assert.equal(stored.autoReconnect, false, 'unrelated updates must preserve autoReconnect preference');
  assert.equal(stored.wellFamiliarConfirm, false, 'unrelated updates must preserve wellFamiliarConfirm preference');
  assert.equal(config.resolveTheme('system', true), 'dark');
  assert.equal(config.resolveTheme('system', false), 'light');
  assert.equal(config.resolveTheme('light', true), 'light');
  let received;
  config.watch((value) => { received = value; });
  watcher({ maimemoKeyboardSettings: { newValue: stored } }, 'sync');
  assert.equal(received, undefined, 'changes to a different storage area are ignored');
  watcher({ maimemoKeyboardSettings: { newValue: stored } }, 'local');
  assert.equal(received.appearance.theme, 'dark');
  assert.equal(received.shortcuts.familiar, 'Alt+Q');
  console.log(`${namespace} API settings migration and persistence tests passed`);
}
