// The persistent provider owns the verified profile's tabs. The operator has
// requested one managed tab; extension and stale chat tabs are closed as well.
export async function managedPage(browser, conversationId, conversationIdFrom) {
  const pages = await browser.pages();
  const chatPage = page => {
    try { return ['chatgpt.com', 'chat.openai.com'].includes(new URL(page.url()).hostname); }
    catch { return false; }
  };
  const page = (conversationId && pages.find(p => conversationIdFrom(p.url()) === conversationId)) ||
    pages.find(chatPage) || await browser.newPage();
  await closeOtherPages(browser, page);
  return page;
}

export async function closeOtherPages(browser, page) {
  for (const other of await browser.pages()) {
    if (other !== page) await other.close();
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
