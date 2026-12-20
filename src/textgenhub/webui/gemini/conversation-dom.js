// Read the URL and the role-bound transcript in one evaluation.
export function readGeminiDom() {
  const visible = el => !!el && el.getClientRects().length > 0;
  // Gemini renders Markdown as HTML. Preserve fenced code and its language
  // so structured responses can be consumed without losing their delimiters.
  const markdown = node => {
    if (node.nodeType === 3) return node.textContent || '';
    if (node.nodeType !== 1 || node.matches('button,svg,script,style,[aria-hidden="true"]')) return '';
    if (node.matches('code-block, pre')) {
      const code = node.querySelector('code') || node.querySelector('pre') || node;
      const language = node.getAttribute('data-language') || code.getAttribute('data-language') ||
        code.getAttribute('data-code-language') ||
        code.className?.toString().match(/language-([a-z0-9_+-]+)/i)?.[1] ||
        node.querySelector('.code-block-language, .code-block-decoration .language')?.textContent?.trim() || '';
      const body = (code.textContent || '').replace(/\n$/, '');
      const fence = '`'.repeat(Math.max(2, ...[...body.matchAll(/`+/g)].map(m => m[0].length)) + 1);
      return '\n\n' + fence + (/^[a-z0-9_+-]+$/i.test(language) && language !== 'unset' ? language : '') + '\n' + body + '\n' + fence + '\n\n';
    }
    if (node.tagName === 'MATH' || node.matches('.katex')) {
      const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
      if (tex) return '$' + tex + '$';
    }
    if (node.tagName === 'UL' || node.tagName === 'OL') {
      const items = [...node.children].filter(e => e.tagName === 'LI').map((li, i) =>
        (node.tagName === 'OL' ? (Number(node.getAttribute('start') || 1) + i) + '. ' : '- ') +
        [...li.childNodes].map(markdown).join('').trim());
      return '\n\n' + items.join('\n') + '\n\n';
    }
    const text = [...node.childNodes].map(markdown).join('');
    switch (node.tagName) {
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
        return '\n\n' + '#'.repeat(Number(node.tagName[1])) + ' ' + text.trim() + '\n\n';
      case 'P': return '\n\n' + text.trim() + '\n\n';
      case 'BR': return '\n';
      case 'STRONG': case 'B': return '**' + text + '**';
      case 'EM': case 'I': return '*' + text + '*';
      case 'CODE': return '`' + text + '`';
      case 'A': {
        const href = node.getAttribute('href');
        return href && /^(https?:|\/)/i.test(href) ? '[' + text + '](' + href + ')' : text;
      }
      case 'BLOCKQUOTE': return '\n\n' + text.trim().split('\n').map(l => '> ' + l).join('\n') + '\n\n';
      default: return text;
    }
  };
  const turns = [...document.querySelectorAll('user-query, model-response')].map(el => {
    if (el.tagName.toLowerCase() === 'user-query') {
      const lines = [...el.querySelectorAll('.query-text-line')];
      // Older Gemini turns can be outside the visible viewport. Their text
      // remains in the DOM even when innerText is empty.
      return { role: 'user', text: lines.map(line => line.textContent || '').join('\n').trim() };
    }
    const body = el.querySelector('.model-response-text .markdown') || el.querySelector('.model-response-text');
    return { role: 'assistant', text: body ? markdown(body).replace(/\n{3,}/g, '\n\n').trim() : '',
      finished: !!el.querySelector('.response-footer.complete') };
  });
  const dialogs = [...document.querySelectorAll('mat-dialog-container, [role="dialog"]')].filter(visible);
  const signIn = [...document.querySelectorAll('button, a, [role="button"]')].some(el => visible(el) &&
    /^(sign in|log in|bejelentkezés)$/i.test((el.getAttribute('aria-label') || el.innerText || '').trim()));
  const login = signIn || dialogs.some(el => el.querySelector('button.sign-in-button'));
  const stop = [...document.querySelectorAll('button')].some(b => visible(b) &&
    (b.classList.contains('stop-button') || /^(stop response|stop generating|válasz leállítása)$/i.test(b.getAttribute('aria-label') || '')));
  const generating = stop || !!document.querySelector('model-response .model-response-label-announcer[aria-busy="true"]');
  const alert = [...document.querySelectorAll('[role="alert"], mat-snack-bar-container')].filter(visible)
    .map(el => el.innerText).join(' ');
  const limited = /(?:you(?:'ve| have) (?:reached|hit) (?:your|the) limit|usage limit|too many requests)/i.test(alert);
  const last = turns.at(-1);
  const generationError = last?.role === 'assistant' && last.finished &&
    /^(?:I encountered an error doing what you asked\. Could you try again\??|Something went wrong\.?(?: Please try again\.?)?)$/i.test(last.text.trim());
  return { url: location.href, turns, generating, problem: login ? 'authentication_required' :
    limited ? 'usage_limit_reached' : generationError ? 'failed' : null };
}

export function geminiId(value) {
  if (typeof value !== 'string') return null;
  if (/^[a-f0-9]{16}$/i.test(value)) return value.toLowerCase();
  try {
    const url = new URL(value);
    const match = url.pathname.match(/^(?:\/u\/\d+)?\/app\/([a-f0-9]{16})\/?$/i);
    return url.origin === 'https://gemini.google.com' && !url.username && !url.password
      ? match?.[1]?.toLowerCase() || null : null;
  } catch { return null; }
}
export function geminiHome(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://gemini.google.com' && !url.username && !url.password &&
      /^(?:\/u\/\d+)?\/app\/?$/.test(url.pathname);
  } catch { return false; }
}
