'use strict';
const utils = globalThis.MaimemoShortcutUtils;
const config = globalThis.MaimemoSettings;
const descriptions = { reveal: '先显示当前单词释义', familiar: '认识 · 绿色按钮', vague: '模糊 · 黄色按钮', forget: '忘记 · 红色按钮', wellFamiliar: '熟知 · 原网页顶部操作' };
const flags = ['cleanPage', 'hideToasts', 'redesign', 'trafficLights'];
let settings;
let savedSettings;

function setStatus(message, error = false) {
  const node = document.querySelector('#status');
  node.textContent = message;
  node.classList.toggle('error', error);
}

function clearInvalidMarks() {
  for (const input of document.querySelectorAll('#shortcut-fields input')) input.removeAttribute('aria-invalid');
}

function syncTypingControls() {
  const enabled = document.querySelector('#typingEnabled').checked;
  document.querySelector('#hideWordOnReveal').disabled = !enabled;
}

function render() {
  document.querySelector('#enabled').checked = settings.enabled;
  document.querySelector('#autoStart').checked = settings.autoStart;
  document.querySelector('#autoReconnect').checked = settings.autoReconnect;
  document.querySelector('#wellFamiliarConfirm').checked = settings.wellFamiliarConfirm;
  document.querySelector('#typingEnabled').checked = settings.typing.enabled;
  document.querySelector('#hideWordOnReveal').checked = settings.typing.hideWordOnReveal;
  syncTypingControls();
  for (const flag of flags) document.querySelector(`#${flag}`).checked = settings.appearance[flag];
  document.querySelector('#theme').value = settings.appearance.theme;
  document.querySelector('#glass').value = settings.appearance.glass;
  document.documentElement.dataset.theme = settings.appearance.theme;
  document.documentElement.dataset.glass = settings.appearance.glass;
  const container = document.querySelector('#shortcut-fields');
  container.replaceChildren();
  for (const action of config.ACTIONS) {
    const row = document.createElement('div');
    row.className = 'field';
    const label = document.createElement('label');
    label.htmlFor = `shortcut-${action}`;
    label.textContent = config.LABELS[action];
    const description = document.createElement('small');
    description.textContent = descriptions[action];
    label.append(description);
    const input = document.createElement('input');
    input.id = label.htmlFor;
    input.type = 'text';
    input.readOnly = true;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = '未设置';
    input.value = settings.shortcuts[action];
    input.setAttribute('aria-label', `${config.LABELS[action]}快捷键`);
    input.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229 || ['Process', 'Dead'].includes(event.key)) {
        setStatus('录制字母快捷键时，请先切换为英文输入模式。', true);
        return;
      }
      if (['Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
      event.preventDefault();
      if (event.repeat) return;
      const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
      if (plain && event.key === 'Escape') {
        input.value = (savedSettings ?? settings).shortcuts[action];
        clearInvalidMarks();
        setStatus('已撤销本项快捷键编辑。');
        return;
      }
      if (plain && ['Delete', 'Backspace'].includes(event.key)) {
        input.value = '';
        clearInvalidMarks();
        setStatus('已清空该快捷键，点击“保存设置”后生效。');
        return;
      }
      const formatted = utils.formatEventShortcut(event);
      if (formatted) {
        input.value = formatted;
        clearInvalidMarks();
      }
    });
    row.append(label, input);
    container.append(row);
  }
}

function collect() {
  return config.normalize({
    enabled: document.querySelector('#enabled').checked,
    autoStart: document.querySelector('#autoStart').checked,
    autoReconnect: document.querySelector('#autoReconnect').checked,
    wellFamiliarConfirm: document.querySelector('#wellFamiliarConfirm').checked,
    appearance: { ...Object.fromEntries(flags.map((flag) => [flag, document.querySelector(`#${flag}`).checked])), theme: document.querySelector('#theme').value, glass: document.querySelector('#glass').value },
    typing: {
      enabled: document.querySelector('#typingEnabled').checked,
      hideWordOnReveal: document.querySelector('#hideWordOnReveal').checked
    },
    shortcuts: Object.fromEntries(config.ACTIONS.map((action) => [action, document.querySelector(`#shortcut-${action}`).value]))
  });
}

document.querySelector('#typingEnabled').addEventListener('change', syncTypingControls);

document.querySelector('#theme').addEventListener('change', (event) => {
  document.documentElement.dataset.theme = event.target.value;
});
document.querySelector('#glass').addEventListener('change', (event) => {
  document.documentElement.dataset.glass = event.target.value;
});
document.querySelector('#save').addEventListener('click', async () => {
  const next = collect();
  clearInvalidMarks();
  const duplicates = utils.findDuplicateShortcuts(next.shortcuts);
  if (duplicates.length) {
    for (const action of duplicates.flat()) document.querySelector(`#shortcut-${action}`).setAttribute('aria-invalid', 'true');
    setStatus(`快捷键重复：${duplicates.map((group) => group.map((action) => config.LABELS[action]).join('、')).join('；')}`, true);
    return;
  }
  const save = document.querySelector('#save');
  save.disabled = true;
  try {
    settings = await config.update(next);
    savedSettings = settings;
    render();
    setStatus('已保存，打开的学习页会自动应用。');
  } catch { setStatus('保存失败，请重试。', true); }
  finally { save.disabled = false; }
});
document.querySelector('#reset').addEventListener('click', () => {
  settings = config.normalize();
  render();
  setStatus('已恢复默认值，点击“保存设置”后生效。');
});
(async () => {
  try {
    settings = await config.read();
    savedSettings = settings;
    render();
    document.querySelector('#save').disabled = false;
    document.querySelector('#reset').disabled = false;
  } catch { setStatus('设置读取失败，请重新打开此页。', true); }
})();
