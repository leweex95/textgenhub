const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

describe('Gemini transcript DOM', function () {
  this.timeout(30000);
  let browser, page, readGeminiDom;
  before(async () => {
    ({ readGeminiDom } = await import('../src/textgenhub/webui/gemini/conversation-dom.js'));
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    page = await browser.newPage();
  });
  after(async () => { if (browser) await browser.close(); });
  it('preserves fenced response footers and requires terminal evidence', async () => {
    await page.setContent('<user-query><div class="query-text"><h5>Hidden label</h5>' +
      '<p class="query-text-line">Question</p><p class="query-text-line">Second line</p></div></user-query>' +
      '<model-response><div class="model-response-text"><div class="markdown"><p>Result</p>' +
      '<code-block><span class="code-block-language">orchestrator-response-v1</span>' +
      '<button>Copy</button><pre><code>{"schema_version":"1.0"}</code></pre></code-block>' +
      '</div></div><div class="response-footer complete"></div></model-response>');
    const snapshot = await page.evaluate(readGeminiDom);
    assert.equal(snapshot.turns[0].text, 'Question\nSecond line');
    assert.equal(snapshot.turns[1].finished, true);
    assert.match(snapshot.turns[1].text, /```orchestrator-response-v1\n\{"schema_version":"1.0"\}\n```$/);
    assert.doesNotMatch(snapshot.turns[1].text, /Copy/);
    await page.evaluate(() => document.querySelector('.response-footer').classList.remove('complete'));
    assert.equal((await page.evaluate(readGeminiDom)).turns[1].finished, false);
  });
  it('detects the signed-out header even when the composer is available', async () => {
    await page.setContent('<button>Sign in</button><div class="ql-editor" contenteditable="true"></div>');
    assert.equal((await page.evaluate(readGeminiDom)).problem, 'authentication_required');
  });
  it('reads the language from Gemini code-container attributes', async () => {
    await page.setContent('<model-response><div class="model-response-text"><div class="markdown">' +
      '<code-block><pre><code data-code-language="orchestrator-response-v1">{"schema_version":"1.0"}</code></pre>' +
      '</code-block></div></div><div class="response-footer complete"></div></model-response>');
    const snapshot = await page.evaluate(readGeminiDom);
    assert.equal(snapshot.turns[0].text, '```orchestrator-response-v1\n{"schema_version":"1.0"}\n```');
  });
  it('reads historical user turns when their container is hidden', async () => {
    await page.setContent('<user-query style="display:none"><p class="query-text-line">Historical prompt</p></user-query>');
    assert.equal((await page.evaluate(readGeminiDom)).turns[0].text, 'Historical prompt');
  });
  it('does not deliver the Gemini error message as a successful response', async () => {
    await page.setContent('<model-response><div class="model-response-text">' +
      'I encountered an error doing what you asked. Could you try again?</div>' +
      '<div class="response-footer complete"></div></model-response>');
    assert.equal((await page.evaluate(readGeminiDom)).problem, 'failed');
  });
});
