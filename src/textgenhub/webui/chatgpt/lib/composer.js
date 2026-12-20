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
