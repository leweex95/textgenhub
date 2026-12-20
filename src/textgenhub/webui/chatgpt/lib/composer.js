// Shared by composer preparation and verification. Keep selection order identical.
export const composerSelectors = [
  '[contenteditable="true"]#prompt-textarea',
  '[contenteditable="true"][data-testid="composerInput"]',
  'form [contenteditable="true"][role="textbox"]',
  '[contenteditable="true"][aria-label="Work with ChatGPT"]',
  '.ProseMirror[contenteditable="true"]',
  'textarea#prompt-textarea',
  'form textarea'
];
export function readComposerText(selectors) {
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el && !(el.offsetParent === null && el.getAttribute('aria-hidden') === 'true')) {
      if (typeof el.value === 'string') return el.value;
      // innerText can insert visual line breaks inside a long word. Reconstruct
      // editor text from nodes, retaining actual paragraph and line boundaries.
      if (el.childNodes) {
        const readNode = node => {
          if (node.nodeType === 3) return node.textContent || '';
          if (node.nodeName === 'BR') return '\n';
          const text = [...node.childNodes].map(readNode).join('');
          return text + (['P', 'DIV'].includes(node.nodeName) ? '\n' : '');
        };
        return [...el.childNodes].map(readNode).join('');
      }
      return el.innerText || '';
    }
  }
  return '';
}

// Let the editor process real input events when replacing a stale draft.
// Direct DOM mutation can leave the editor's internal document unchanged.
export async function replaceComposerText(page, selector, prompt) {
  await page.focus(selector);
  await page.keyboard.down('Control');
  try { await page.keyboard.press('A'); } finally { await page.keyboard.up('Control'); }
  await page.keyboard.press('Backspace');
  await page.waitForFunction(selectors => {
    const el = document.querySelector(selectors);
    return !!el && !(el.innerText || el.value || '').trim();
  }, { timeout: 5000 }, selector);
  await page.keyboard.sendCharacter(prompt);
  // Allow the editor's input handler to commit its state before clicking Send.
  await new Promise(resolve => setTimeout(resolve, 500));
}
