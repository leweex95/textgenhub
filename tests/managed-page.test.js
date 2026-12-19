const assert = require('node:assert/strict');

describe('Verified profile tab ownership', () => {
  it('keeps the addressed tab and closes stale chat and extension tabs', async () => {
    const { managedPage } = await import('../src/textgenhub/webui/chatgpt/lib/managed-page.js');
    const { conversationIdFrom } = await import('../src/textgenhub/webui/chatgpt/lib/conversation-store.js');
    const id = '01234567-89ab-cdef-0123-456789abcdef';
    const closed = [];
    const page = url => ({ url: () => url, close: async () => closed.push(url) });
    const target = page('https://chatgpt.com/c/' + id);
    const pages = [page('chrome-extension://example/start'), page('https://chatgpt.com/'), target];
    assert.equal(await managedPage({ pages: async () => pages }, id, conversationIdFrom), target);
    assert.equal(closed.length, 2);
    assert(!closed.includes(target.url()));
  });
  it('fails closed if a stray tab cannot be closed', async () => {
    const { managedPage } = await import('../src/textgenhub/webui/chatgpt/lib/managed-page.js');
    const pages = [{ url: () => 'https://chatgpt.com/' }, {
      url: () => 'chrome-extension://example/start', close: async () => { throw new Error('close failed'); }
    }];
    await assert.rejects(managedPage({ pages: async () => pages }, null, () => null), /close failed/);
  });
});
