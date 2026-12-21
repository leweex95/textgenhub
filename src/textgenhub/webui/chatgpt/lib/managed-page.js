// Only ChatGPT tabs belong to this cleanup. Other providers may share the browser.
export function isChatPage(page) {
  try {
    const url = new URL(page.url());
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      ['chatgpt.com', 'chat.openai.com'].includes(url.hostname);
  } catch { return false; }
}

// Call while holding the browser session lock. Prefer the addressed conversation.
export async function managedPage(browser, conversationId, conversationIdFrom) {
  const pages = await browser.pages();
  const chatPages = pages.filter(isChatPage);
  const page = (conversationId && chatPages.find(p => conversationIdFrom(p.url()) === conversationId)) ||
    chatPages[0] || pages.find(p => ['about:blank', 'chrome://newtab/'].includes(p.url())) ||
    await browser.newPage();
  await closeOtherPages(browser, page);
  return page;
}

export async function closeOtherPages(browser, page) {
  for (const other of await browser.pages()) {
    if (other !== page && isChatPage(other)) await other.close();
  }
}

// A fresh document prevents a stale editor model from submitting an old draft.
export function requiresConversationNavigation(currentId, targetId, submitting) {
  return !!targetId && (submitting || currentId !== targetId);
}

export async function recoverSuspendedNavigation(open) {
  try { return await open(false); }
  catch (error) {
    if (error.state) throw error;
    return await open(true);
  }
}
