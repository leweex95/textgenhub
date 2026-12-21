const assert = require('node:assert/strict');

describe('ChatGPT tab ownership', () => {
  it('keeps the addressed tab, closes duplicate chats and preserves unrelated tabs', async () => {
    const { managedPage } = await import('../src/textgenhub/webui/chatgpt/lib/managed-page.js');
    const { conversationIdFrom } = await import('../src/textgenhub/webui/chatgpt/lib/conversation-store.js');
    const id = '01234567-89ab-cdef-0123-456789abcdef';
    const closed = [];
    const page = url => ({ url: () => url, close: async () => closed.push(url) });
    const target = page('https://chatgpt.com/c/' + id);
    const pages = [page('chrome-extension://example/start'), page('https://chatgpt.com/'),
      page('https://gemini.google.com/app'), page('https://chatgpt.com.attacker.invalid/'), target];
    const browser = { pages: async () => pages, newPage: async () => { throw new Error('unexpected tab'); } };
    assert.equal(await managedPage(browser, id, conversationIdFrom), target);
    assert.deepEqual(closed, ['https://chatgpt.com/']);
  });

  it('reuses a blank tab when no chat exists', async () => {
    const { managedPage } = await import('../src/textgenhub/webui/chatgpt/lib/managed-page.js');
    const blank = { url: () => 'about:blank' };
    const browser = { pages: async () => [blank], newPage: async () => { throw new Error('unexpected tab'); } };
    assert.equal(await managedPage(browser), blank);
  });

  it('fails closed if a duplicate chat cannot be closed', async () => {
    const { managedPage } = await import('../src/textgenhub/webui/chatgpt/lib/managed-page.js');
    const pages = [{ url: () => 'https://chatgpt.com/' }, {
      url: () => 'https://chat.openai.com/', close: async () => { throw new Error('close failed'); }
    }];
    await assert.rejects(managedPage({ pages: async () => pages }), /close failed/);
  });
});
