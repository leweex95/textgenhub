// Shared by composer preparation and verification. Keep selection order identical.
export const composerSelectors = [
  '[contenteditable="true"]#prompt-textarea',
  '[contenteditable="true"][data-testid="composerInput"]',
  '[contenteditable="true"][role="textbox"]',
  'textarea'
];
export function readComposerText(selectors) {
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el && !(el.offsetParent === null && el.getAttribute('aria-hidden') === 'true'))
      return el.innerText || el.value || '';
  }
  return '';
}
