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
  it('preserves the live Markdown footer and ignores agent progress and code controls', async () => {
    await page.setContent('<main><div data-transcript-key><h4 data-conversation-role="user">You</h4>' +
      '<div data-user-message-bubble>Prompt <div data-code-block data-language="json"><button>Copy</button><code>{"a":1}</code></div></div></div>' +
      '<div data-transcript-key><span data-chatgpt-agent-turn-start><h4 data-conversation-role="assistant">ChatGPT</h4>Working</span></div>' +
      '<div data-transcript-key data-local-conversation-final-assistant="true"><h4 data-conversation-role="assistant">ChatGPT</h4>' +
      '<div data-response-body><div data-final-response><h2>Review</h2><p>Details</p>' +
      '<div data-code-block data-language="orchestrator-response-v1"><button>Copy</button><code>{"schema_version":"1.0"}</code></div>' +
      '</div></div></div></main>');
    const snapshot = await page.evaluate(readConversationDom);
    assert.equal(snapshot.turns[0].text, 'Prompt {"a":1}');
    assert.equal(snapshot.turns[1].intermediate, true);
    assert.equal(snapshot.turns[2].finished, true);
    assert.match(snapshot.turns[2].text, /## Review/);
    assert.match(snapshot.turns[2].text, /```orchestrator-response-v1\n\{"schema_version":"1.0"\}\n```$/);
    assert.doesNotMatch(snapshot.turns[2].text, /Copy|ChatGPT/);
  });
  it('escapes backslashes before table delimiters in Markdown', async () => {
    await page.setContent('<main><div data-message-author-role="assistant" data-message-status="finished_successfully" data-end-turn="true"><table><tr><th>Path</th></tr><tr><td>one\\|two</td></tr></table></div></main>');
    const text = (await page.evaluate(readConversationDom)).turns[0].text;
    assert.ok(text.includes(String.raw`one\\\|two`), text);
  });

  it('detects the chat-open refusal and its retry time outside the transcript', async () => {
    const { readChatOpenBlock } = await import('../src/textgenhub/webui/chatgpt/lib/chat-open-block.js');
    await page.setContent('<main><div><p>We couldn’t open this chat.</p><span>Try again at 9:43:29 PM.</span></div></main>');
    assert.deepEqual(await page.evaluate(readChatOpenBlock), { retryTime: '9:43:29 PM' });
    await page.setContent("<main><div>We couldn't open this chat</div><button>Try again</button></main>");
    assert.deepEqual(await page.evaluate(readChatOpenBlock), { retryTime: null });
    await page.setContent('<main><div data-transcript-key><p>We couldn’t open this chat</p></div></main>');
    assert.equal(await page.evaluate(readChatOpenBlock), null);
  });
  it('fails closed on missing response containers and supports legacy markup', async () => {
    await page.setContent('<main><div data-transcript-key><h4 data-conversation-role="assistant">ChatGPT</h4></div></main>');
    assert.equal((await page.evaluate(readConversationDom)).turns[0].role, 'unknown');
    await page.setContent('<main><div data-message-author-role="user">Old</div></main>');
    assert.deepEqual((await page.evaluate(readConversationDom)).turns, [{ role: 'user', text: 'Old' }]);
    assert.equal(await page.evaluate(hasExactUserTurn, 'Old'), true);
  });
});
