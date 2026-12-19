 // Runs inside the page. Return malformed role evidence when a container cannot
// be identified, so reconciliation fails closed.
export function readConversationDom() {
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
    return !!terminal && (terminal.getAttribute('data-end-turn') === 'true' ||
      terminal.getAttribute('data-message-end-turn') === 'true');
  };
  let turns;
  if (legacy.length) {
    turns = legacy.map(e => {
      const role = e.getAttribute('data-message-author-role');
      return { role, text: (e.innerText || e.textContent || '').trim(),
        ...(role === 'assistant' ? { finished: finished(e) } : {}) };
    })
      .filter(t => ['user', 'assistant'].includes(t.role));
  } else {
    turns = [...document.querySelectorAll('main [data-conversation-role]')].map(heading => {
      const role = heading.getAttribute('data-conversation-role');
      const container = heading.closest('[data-transcript-key]');
      const body = container?.querySelector(role === 'user' ? '[data-user-message-bubble]' : '[data-response-body]');
      return { role: body && ['user', 'assistant'].includes(role) ? role : 'unknown',
        text: (body?.innerText || body?.textContent || '').trim(),
        ...(role === 'assistant' ? { finished: finished(container) } : {}) };
    });
  }
  return { turns, problem, url: typeof location === 'undefined' ? null : location.href,
    generating: !!document.querySelector('button[aria-label*="Stop streaming"],button[data-testid="stop-button"],button[aria-label="Stop generating"]') };
}

export function hasExactUserTurn(expected) {
  const normalize = text => (text || '').replace(/\s+/g, ' ').trim();
  const old = [...document.querySelectorAll('main [data-message-author-role="user"]')];
  const current = [...document.querySelectorAll('main [data-conversation-role="user"]')]
    .map(h => h.closest('[data-transcript-key]')?.querySelector('[data-user-message-bubble]')).filter(Boolean);
  return [...old, ...current].some(e => normalize(e.innerText || e.textContent) === expected);
}
