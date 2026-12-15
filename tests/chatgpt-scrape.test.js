const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

describe('ChatGPT response scraping', function () {
  this.timeout(30000);

  let browser;
  let page;
  let scrapeResponse;

  before(async function () {
    ({ scrapeResponse } = await import('../src/textgenhub/webui/chatgpt/lib/index.js'));
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    page = await browser.newPage();
  });

  after(async function () {
    if (browser) await browser.close();
  });

  it('scrapes only the new assistant turn from ChatGPT accessible headings', async function () {
    await page.setContent(`
      <main>
        <div><h4>You said:</h4><div>Earlier question</div></div>
        <div><h4>ChatGPT said:</h4><div>Earlier answer</div></div>
        <div><h4>You said:</h4><div>New question</div></div>
        <div><h4>ChatGPT said:</h4><div>New answer</div></div>
      </main>
    `);

    assert.equal(await scrapeResponse(page, 1), 'New answer');
  });

  it('does not return an earlier assistant turn when no new response exists', async function () {
    await page.setContent(`
      <main><div><h4>ChatGPT said:</h4><div>Earlier answer</div></div></main>
    `);

    await assert.rejects(
      scrapeResponse(page, 1),
      /No new assistant responses found/
    );
  });
});

describe('ChatGPT exact conversation deletion', function () {
  this.timeout(30000);
  const target = '01234567-89ab-cdef-0123-456789abcdef';
  const other = 'abcdef01-2345-6789-abcd-ef0123456789';
  let browser, page, deleteConversation;
  before(async () => {
    ({ deleteConversation } = await import('../src/textgenhub/webui/chatgpt/lib/index.js'));
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', req => req.respond({ status: 200, contentType: 'text/html', body: '<html></html>' }));
  });
  after(async () => { if (browser) await browser.close(); });
  it('deletes only the matching history item and verifies removal', async () => {
    await page.goto('https://chatgpt.com/c/' + target);
    await page.setContent(`
      <div id="hidden-copy" hidden><a href="/c/${target}">Same title</a></div>
      <div id="target"><a href="/c/${target}">Same title</a><button aria-haspopup="menu" onclick="document.querySelector('#menu').hidden=false">Options</button></div>
      <div id="other"><a href="/c/${other}">Same title</a><button aria-haspopup="menu" onclick="throw Error('wrong item')">Options</button></div>
      <div id="menu" role="menu" hidden><button role="menuitem" onclick="document.querySelector('#menu').hidden=true;document.querySelector('#confirm').hidden=false">Delete</button></div>
      <div id="confirm" role="dialog" hidden>Delete chat?<button onclick="document.querySelector('#target').remove();document.querySelector('#hidden-copy').remove();document.querySelector('#confirm').hidden=true;history.pushState({}, '', '/')">Delete</button></div>
    `);
    await assert.rejects(deleteConversation(page, other), /does not match target/);
    await deleteConversation(page, target);
    assert.equal(await page.$('#target'), null);
    assert.ok(await page.$('#other'));
    assert.equal(new URL(page.url()).pathname, '/');
  });
});

describe('ChatGPT stdin prompt admission (offline)', function () {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const cli = path.resolve(__dirname, '../src/textgenhub/webui/chatgpt/chatgpt_cli.js');
  it('accepts a long UTF-8 stdin prompt without contacting a browser', function () {
    const prompt = 'synthetic α'.repeat(8000);
    const r = spawnSync(process.execPath, [cli, '--prompt-stdin', '--format', 'invalid'], { input: prompt, encoding: 'utf8', timeout: 10000 });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Invalid format/);
    assert.ok(!r.stderr.includes(prompt));
  });
  it('rejects mixed prompt input modes before browser connection', function () {
    const r = spawnSync(process.execPath, [cli, '--prompt', 'synthetic', '--prompt-stdin'], { encoding: 'utf8', timeout: 10000 });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Use exactly one prompt input/);
  });
});


describe('ChatGPT single-attempt submission protection (offline)', function () {
  this.timeout(30000);
  it('refuses to submit into a browser with an unresolved streaming request', async function () {
    const { sendPrompt } = await import('../src/textgenhub/webui/chatgpt/lib/index.js');
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    try {
      const page = await browser.newPage();
      await page.setContent('<button id="composer-submit-button" aria-label="Stop streaming">Stop</button><textarea id="composer"></textarea>');
      await page.evaluate(() => { window.submissions = 0; document.addEventListener('keydown', e => { if (e.key === 'Enter') window.submissions++; }); });
      await assert.rejects(sendPrompt(page, 'synthetic', false, 1, null, null, 1), /Previous browser request is still streaming/);
      assert.equal(await page.evaluate(() => window.submissions), 0);
    } finally { await browser.close(); }
  });
});

describe('Content-free browser failure classification', function () {
  it('distinguishes response deadline, malformed output, transport and rejection', async function () {
    const {classifyBrowserFailure, ResponseTimeoutError, ScrapeError, SubmissionUncertainError, LoginRequiredError}=await import('../src/textgenhub/webui/chatgpt/lib/errors.js');
    assert.equal(classifyBrowserFailure(new ResponseTimeoutError()),'timeout');
    assert.equal(classifyBrowserFailure(new ScrapeError()),'malformed_response');
    assert.equal(classifyBrowserFailure(new LoginRequiredError()),'request_rejected');
    assert.equal(classifyBrowserFailure({name:'TargetCloseError',message:'private'}),'transport');
    assert.equal(classifyBrowserFailure(new SubmissionUncertainError()),'unknown');
    assert.equal(classifyBrowserFailure(new Error('private')),'unknown');
    assert.match(new ResponseTimeoutError().message,/do not replay/);
  });
});
