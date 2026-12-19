// ChatGPT's picker is account-dependent. Match displayed labels and verify the
// result before allowing a prompt to be submitted.
export class ModelSelectionError extends Error {
  constructor(reason) {
    super(`ChatGPT model selection failed (${reason}); check the model picker and account access`);
    this.name = 'ModelSelectionError';
    this.reason = reason;
  }
}

export function normalizeModelLabel(value) {
  return String(value).trim().toLowerCase().replace(/^gpt[\s-]*/, '').replace(/\s+/g, ' ');
}

export function validateModelSelection(model, effort, failureMode = 'error') {
  for (const [name, value] of [['model', model], ['effort', effort]]) {
    if (value != null && (typeof value !== 'string' || !value.trim() || value.length > 100 || /[\r\n\0]/.test(value))) {
      throw new TypeError(`${name} must be a nonempty label of at most 100 characters`);
    }
  }
  if (!['error', 'warn'].includes(failureMode)) throw new TypeError('selection failure mode must be error or warn');
}

async function findControl(page, kind, label = '') {
  const handle = await page.evaluateHandle((kind, label) => {
    const visible = el => !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[aria-hidden="true"]');
    const normalize = s => s.trim().toLowerCase().replace(/\s+/g, ' ');
    const selectors = {
      picker: 'button[aria-label="Select ChatGPT model"]',
      menu: '[role="menuitem"], button',
      option: '[role="menuitemradio"], [role="radio"], button',
      slider: '[role="slider"], input[type="range"]'
    };
    const wanted = normalize(label);
    const modelLabel = s => normalize(s).replace(/^gpt[\s-]*/, '');
    return [...document.querySelectorAll(selectors[kind])].find(el => {
      if (!visible(el)) return false;
      if (kind === 'picker' || kind === 'slider') return true;
      const text = el.getAttribute('aria-label') || el.innerText || el.textContent || '';
      return kind === 'option' ? modelLabel(text) === modelLabel(label) : normalize(text) === wanted;
    }) || null;
  }, kind, label);
  const element = handle.asElement();
  if (!element) await handle.dispose();
  return element;
}

async function clickControl(page, kind, label, reason) {
  const element = await findControl(page, kind, label);
  if (!element) throw new ModelSelectionError(reason);
  try {
    if (await element.evaluate(el => el.disabled || el.getAttribute('aria-disabled') === 'true')) {
      throw new ModelSelectionError('unavailable');
    }
    await element.click();
  } finally { await element.dispose(); }
}

async function waitControl(page, kind, label) {
  for (let i = 0; i < 20; i++) {
    const element = await findControl(page, kind, label);
    if (element) return element;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return null;
}

async function pickerText(page) {
  const picker = await findControl(page, 'picker');
  if (!picker) throw new ModelSelectionError('picker_missing');
  try { return await picker.evaluate(el => el.innerText || el.textContent || ''); }
  finally { await picker.dispose(); }
}

async function closePicker(page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
}

async function readEffort(page) {
  return page.evaluate(() => {
    const slider = document.querySelector('[role="slider"], input[type="range"]');
    const value = slider?.getAttribute('aria-valuetext');
    if (value) return value.replace(/,\s*\d+ of \d+\.?$/i, '').trim();
    for (const el of document.querySelectorAll('[role="status"], [aria-live]')) {
      const match = (el.textContent || '').trim().match(/^(.+?),\s*\d+ of \d+\.?$/i);
      if (match) return match[1].trim();
    }
    return null;
  });
}

async function selectEffort(page, effort) {
  // The current picker exposes Power as a menu item with arrow-key controls.
  const slider = await findControl(page, 'slider') || await waitControl(page, 'menu', 'Power');
  if (!slider) throw new ModelSelectionError('effort_control_missing');
  const original = await readEffort(page);
  const target = effort.trim().toLowerCase();
  const readAfterKey = async key => {
    await page.keyboard.press(key);
    await new Promise(resolve => setTimeout(resolve, 150));
    return (await readEffort(page))?.toLowerCase();
  };
  try {
    if (original?.toLowerCase() === target) return;
    await slider.focus();
    let value = original?.toLowerCase();
    if (!value) throw new ModelSelectionError('effort_unverified');
    for (let i = 0; i < 12; i++) {
      const previous = value;
      value = await readAfterKey('ArrowLeft');
      if (!value) throw new ModelSelectionError('effort_unverified');
      if (value === previous) break;
    }
    const seen = new Set();
    for (let i = 0; i < 12 && value && !seen.has(value); i++) {
      if (value === target) return;
      seen.add(value);
      value = await readAfterKey('ArrowRight');
    }
    // Restore the previous level when the requested one is unavailable.
    if (original) {
      for (let i = 0; i < 12; i++) {
        const previous = (await readEffort(page))?.toLowerCase();
        if (await readAfterKey('ArrowLeft') === previous) break;
      }
      for (let i = 0; i < 12; i++) {
        if (await readEffort(page) === original) break;
        await readAfterKey('ArrowRight');
      }
    }
    throw new ModelSelectionError('effort_unavailable');
  } finally { await slider.dispose(); }
}

export async function selectChatGPTModel(page, { model = null, effort = null, failureMode = 'error' } = {}) {
  validateModelSelection(model, effort, failureMode);
  if (model == null && effort == null) return;
  try {
    const picker = await waitControl(page, 'picker');
    if (!picker) throw new ModelSelectionError('picker_missing');
    await picker.dispose();
    await clickControl(page, 'picker', '', 'picker_missing');
    if (model != null) {
      const menu = await waitControl(page, 'menu', 'Select model');
      if (!menu) throw new ModelSelectionError('model_menu_missing');
      await menu.dispose();
      await clickControl(page, 'menu', 'Select model', 'model_menu_missing');
      let option = await waitControl(page, 'option', model);
      if (!option) {
        const older = await findControl(page, 'menu', 'Older models');
        if (older) {
          try { await older.click(); } finally { await older.dispose(); }
          option = await waitControl(page, 'option', model);
        }
      }
      if (!option) throw new ModelSelectionError('model_unavailable');
      await option.dispose();
      await clickControl(page, 'option', model, 'model_unavailable');
      await closePicker(page);
      const displayed = normalizeModelLabel(await pickerText(page));
      const requested = normalizeModelLabel(model);
      if (displayed !== requested && !displayed.startsWith(requested + ' ')) throw new ModelSelectionError('model_unverified');
      if (effort != null) await clickControl(page, 'picker', '', 'picker_missing');
    }
    if (effort != null) await selectEffort(page, effort);
  } catch (error) {
    const failure = error instanceof ModelSelectionError ? error : new ModelSelectionError('ui_changed');
    if (failureMode === 'error') throw failure;
    return { warning: failure.message };
  } finally {
    try { await closePicker(page); } catch { /* browser may have closed */ }
  }
}
