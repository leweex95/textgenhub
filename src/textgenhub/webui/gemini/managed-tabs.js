import { geminiId, geminiHome } from './conversation-dom.js';

async function hasDraft(page) {
  try {
    return await page.$eval('div.ql-editor[contenteditable="true"][role="textbox"]',
      el => !!el.innerText.trim() || !!el.querySelector('img, [contenteditable="false"]'));
  } catch { return true; }
}

// Only tabs created and recorded by TextGenHub are eligible for cleanup.
export async function tabId(page) {
  const session = await page.createCDPSession();
  try { return (await session.send('Target.getTargetInfo')).targetInfo.targetId; }
  finally { await session.detach(); }
}
export async function managedPages(browser, tabs) {
  const found = [];
  for (const page of await browser.pages()) {
    let id;
    try { id = await tabId(page); } catch { continue; }
    if (tabs[id] && (geminiId(page.url()) || geminiHome(page.url())))
      found.push({ id, page, handle: tabs[id].handle });
  }
  return found;
}
export async function closeObsolete(browser, tabs, conversations, session) {
  const closed = [];
  for (const { id, page, handle } of await managedPages(browser, tabs)) {
    const item = conversations[handle];
    if (tabs[id].session !== session || !item) continue;
    if (Object.values(item.requests).some(r => !['completed', 'failed'].includes(r.state))) continue;
    // A user may have navigated the managed tab to a different conversation.
    if (item.conversationId && geminiId(page.url()) !== item.conversationId) continue;
    if (await hasDraft(page)) continue;
    try { await page.close(); closed.push(id); } catch {}
  }
  return closed;
}

// Legacy tabs predate target tracking. Closing them requires explicit opt-in,
// a registered completed conversation, and a terminal live transcript.
export async function closeLegacy(browser, tabs, conversations, session, readDom) {
  const closed = [];
  for (const page of await browser.pages()) {
    const conversationId = geminiId(page.url());
    if (!conversationId) continue;
    const item = Object.values(conversations).find(c => c.session === session && c.conversationId === conversationId);
    if (!item || !Object.keys(item.requests).length ||
        Object.values(item.requests).some(r => r.state !== 'completed')) continue;
    try {
      const dom = await page.evaluate(readDom);
      const last = dom.turns.at(-1);
      if (geminiId(dom.url) !== conversationId || dom.generating || dom.problem ||
          last?.role !== 'assistant' || !last.finished || !last.text) continue;
      if (await hasDraft(page)) continue;
      const id = await tabId(page);
      await page.close();
      closed.push(id);
    } catch {}
  }
  return closed;
}
