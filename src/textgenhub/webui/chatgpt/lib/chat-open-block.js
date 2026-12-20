// Runs in the page. Ignore transcript content so quoted UI text cannot block a chat.
export function readChatOpenBlock() {
  const pattern = /we couldn['\u2019]t open this chat/i;
  const candidates = [...document.querySelectorAll('p,div,span,h1,h2,h3,[role="alert"],[role="alertdialog"]')];
  for (const el of candidates) {
    if (el.closest('[data-message-author-role],[data-transcript-key], [data-turn-transcript],nav,aside,script,style')) continue;
    if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
    const text = (el.innerText || '').trim();
    if (text.length > 250 || !pattern.test(text)) continue;
    // Prefer the smallest matching element, which may omit a sibling retry time.
    let message = text;
    for (let parent = el.parentElement, depth = 0; parent && depth < 4; parent = parent.parentElement, depth++) {
      const candidate = (parent.innerText || '').trim();
      if (candidate.length > 300 || !pattern.test(candidate)) break;
      message = candidate;
      if (/try again at/i.test(message)) break;
    }
    const time = message.match(/try again at\s+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?)/i)?.[1];
    return { retryTime: time || null };
  }
  return null;
}

// The UI displays local wall time without a date. Choose the next occurrence,
// including tomorrow if today's time has passed. An unparseable time requires clearance.
export function chatBlockHold(block, now = Date.now()) {
  let retryAt = null;
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(block?.retryTime || '');
  if (match) {
    let hour = Number(match[1]);
    const minute = Number(match[2]), second = Number(match[3] || 0), period = match[4]?.toLowerCase();
    if (minute < 60 && second < 60 && (period ? hour >= 1 && hour <= 12 : hour < 24)) {
      if (period) hour = hour % 12 + (period === 'pm' ? 12 : 0);
      const date = new Date(now);
      date.setHours(hour, minute, second, 0);
      if (date.getTime() <= now) date.setDate(date.getDate() + 1);
      retryAt = date.getTime();
    }
  }
  return { observedAt: now, retryAt };
}

export function activeChatHold(hold, now = Date.now()) {
  if (!hold) return null;
  if (hold.retryAt != null && hold.retryAt <= now) return null;
  return { state: 'conversation_unavailable', reason: 'provider_chat_open_block',
    permanent: false, ...(hold.retryAt == null ? { requiresConfirmation: true } :
      { retryAt: hold.retryAt, retryAfterMs: hold.retryAt - now }) };
}
