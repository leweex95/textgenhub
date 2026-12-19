const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

describe('ChatGPT transcript DOM variants', function () {
  this.timeout(30000);
  let browser, page, readConversationDom, hasExactUserTurn;
  before(async () => {
    ({ readConversationDom, hasExactUserTurn } = await import('../src/textgenhub/webui/chatgpt/lib/conversation-dom.js'));
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    page = await browser.newPage();
  });
  after(async () => { if (browser) await browser.close(); });
  it('extracts role-bound turns from the current transcript and verifies exact prompts', async () => {
    await page.setContent('<main><div data-turn-transcript><div data-transcript-key><h4 data-conversation-role="user">You</h4><div data-user-message-bubble>Question</div></div><div data-transcript-key data-turn-response><div data-chatgpt-assistant-response><h4 data-conversation-role="assistant">ChatGPT</h4><div data-response-body>Answer</div></div></div></div></main>');
    assert.deepEqual((await page.evaluate(readConversationDom)).turns,
      [{ role: 'user', text: 'Question' }, { role: 'assistant', text: 'Answer', finished: false }]);
    assert.equal(await page.evaluate(hasExactUserTurn, 'Question'), true);
    assert.equal(await page.evaluate(hasExactUserTurn, 'Other'), false);
  });
  it('requires explicit terminal status on the assistant turn', async () => {
    await page.setContent('<main><div data-message-author-role="assistant" data-message-status="finished_successfully">Done</div></main>');
    assert.equal((await page.evaluate(readConversationDom)).turns[0].finished, false);
    await page.setContent('<main><div data-message-author-role="assistant" data-message-status="finished_successfully" data-end-turn="true">Done</div></main>');
    assert.equal((await page.evaluate(readConversationDom)).turns[0].finished, true);
    await page.setContent('<main><div data-message-author-role="assistant" data-message-status="in_progress">Partial</div></main>');
    assert.equal((await page.evaluate(readConversationDom)).turns[0].finished, false);
  });
  it('fails closed on missing response containers and supports legacy markup', async () => {
    await page.setContent('<main><div data-transcript-key><h4 data-conversation-role="assistant">ChatGPT</h4></div></main>');
    assert.equal((await page.evaluate(readConversationDom)).turns[0].role, 'unknown');
    await page.setContent('<main><div data-message-author-role="user">Old</div></main>');
    assert.deepEqual((await page.evaluate(readConversationDom)).turns, [{ role: 'user', text: 'Old' }]);
    assert.equal(await page.evaluate(hasExactUserTurn, 'Old'), true);
  });
});
