 // Runs inside the page. Return malformed role evidence when a container cannot
// be identified, so reconciliation fails closed.
export function readConversationDom() {
  // The current ChatGPT UI renders Markdown into rich elements. innerText
  // loses code fences and language labels, including the orchestrator footer.
  const codeText = node => {
    const lines = [...node.querySelectorAll('.cm-line')];
    return lines.length ? lines.map(line => line.textContent || '').join('\n') :
      (node.querySelector('code')?.textContent ?? node.textContent ?? '');
  };
  const plain = node => {
    if (node.nodeType === 3) return node.textContent || '';
    if (node.nodeType !== 1 || node.matches('button,svg,script,style,[aria-hidden="true"]')) return '';
    if (node.matches('[data-code-block],pre')) return ' ' + codeText(node) + ' ';
    const text = [...node.childNodes].map(plain).join('');
    return /^(DIV|P|BR|LI)$/.test(node.tagName) ? ' ' + text + ' ' : text;
  };
  const markdown = node => {
    if (node.nodeType === 3) return node.textContent || '';
    if (node.nodeType !== 1 || node.matches('button,svg,script,style,[aria-hidden="true"]')) return '';
    if (node.matches('[data-code-block],pre')) {
      const language = node.getAttribute('data-language') ||
        node.querySelector('code')?.getAttribute('data-language') ||
        node.querySelector('code')?.className?.match(/language-([a-z0-9_+-]+)/i)?.[1] || '';
      const body = codeText(node).replace(/\n$/, '');
      const longest = Math.max(2, ...[...body.matchAll(/`+/g)].map(m => m[0].length));
      const fence = '`'.repeat(longest + 1);
      return '\n\n' + fence + (/^[a-z0-9_+-]+$/i.test(language) ? language : '') +
        '\n' + body + '\n' + fence + '\n\n';
    }
    if (node.tagName === 'MATH' || node.matches('.katex')) {
      const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
      if (tex) return '$' + tex + '$';
    }
    if (node.tagName === 'TABLE') {
      const rows = [...node.querySelectorAll('tr')].map(row => [...row.querySelectorAll('th,td')]
        .map(cell => [...cell.childNodes].map(markdown).join('').trim().replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ')));
      if (!rows.length) return '';
      const line = cells => '| ' + cells.join(' | ') + ' |';
      return '\n\n' + [line(rows[0]), line(rows[0].map(() => '---')), ...rows.slice(1).map(line)].join('\n') + '\n\n';
    }
    if (node.tagName === 'UL' || node.tagName === 'OL') {
      const items = [...node.children].filter(e => e.tagName === 'LI').map((li, i) => {
        const text = [...li.childNodes].map(markdown).join('').trim();
        return (node.tagName === 'OL' ? (Number(node.getAttribute('start') || 1) + i) + '. ' : '- ') + text;
      });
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
  const turnText = (element, role) => {
    const original = (element?.innerText || element?.textContent || '').trim();
    const text = element ? (role === 'user' ? plain(element).replace(/\s+/g, ' ').trim() :
      markdown(element).replace(/\n{3,}/g, '\n\n').trim()) : '';
    return { text, ...(original !== text ? { legacyText: original } : {}) };
  };
  const alerts = [...document.querySelectorAll('[role="alert"], [role="alertdialog"]')]
    .map(e => e.innerText || '').join(' ').toLowerCase();
  let problem = null;
  if (/usage limit|reached.*limit|try again after|too many requests/.test(alerts)) problem = 'usage_limit_reached';
  else if (/context (window|length)|conversation is too long|maximum.*(length|tokens)/.test(alerts)) problem = 'context_exhausted';
  else if (/conversation (not found|unavailable)|unable to load conversation/.test(alerts)) problem = 'conversation_unavailable';
  else if (/generation failed|response failed|error generating response/.test(alerts)) problem = 'failed';
  else if (/something went wrong|service unavailable|network error/.test(alerts)) problem = 'service_unavailable';

  const legacy = [...document.querySelectorAll('main [data-message-author-role]')];
  // Only an explicit terminal status is evidence of completion. Text stability
  // and a missing stop button also occur during tool calls and interruptions.
  const finished = element => {
    if (!element) return false;
    const terminal = element.matches('[data-message-status="finished_successfully"]') ? element :
      element.querySelector('[data-message-status="finished_successfully"]');
    return (!!terminal && (terminal.getAttribute('data-end-turn') === 'true' ||
      terminal.getAttribute('data-message-end-turn') === 'true')) ||
      (element.getAttribute('data-local-conversation-final-assistant') === 'true' &&
       !!element.querySelector('[data-final-response]'));
  };
  let turns;
  if (legacy.length) {
    turns = legacy.map(e => {
      const role = e.getAttribute('data-message-author-role');
      return { role, ...turnText(e, role),
        ...(role === 'assistant' ? { finished: finished(e) } : {}) };
    })
      .filter(t => ['user', 'assistant'].includes(t.role));
  } else {
    turns = [...document.querySelectorAll('main [data-conversation-role]')].map(heading => {
      const role = heading.getAttribute('data-conversation-role');
      const container = heading.closest('[data-transcript-key]');
      const identity = container?.getAttribute('data-transcript-key') || undefined;
      const body = container?.querySelector(role === 'user' ? '[data-user-message-bubble]' : '[data-response-body]');
      // Agent progress is a distinct UI turn without a response body. Preserve
      // its position without treating its changing progress text as an answer.
      if (!body && role === 'assistant' && (container?.hasAttribute('data-chatgpt-agent-turn-start') ||
          container?.querySelector('[data-chatgpt-agent-turn-start]')))
        return { role, identity, text: '', intermediate: true, finished: false };
      return { role: body && ['user', 'assistant'].includes(role) ? role : 'unknown',
        identity, ...turnText(body, role), ...(role === 'assistant' ? { finished: finished(container) } : {}) };
    });
  }
  return { turns, problem, url: typeof location === 'undefined' ? null : location.href,
    generating: !!document.querySelector('button[aria-label*="Stop streaming"],button[data-testid="stop-button"],button[aria-label="Stop generating"],[data-is-streaming="true"]') };
}

export function hasExactUserTurn(expected) {
  const normalize = text => (text || '').replace(/\s+/g, ' ').trim();
  const old = [...document.querySelectorAll('main [data-message-author-role="user"]')];
  const current = [...document.querySelectorAll('main [data-conversation-role="user"]')]
    .map(h => h.closest('[data-transcript-key]')?.querySelector('[data-user-message-bubble]')).filter(Boolean);
  return [...old, ...current].some(e => normalize(e.innerText || e.textContent) === expected);
}
