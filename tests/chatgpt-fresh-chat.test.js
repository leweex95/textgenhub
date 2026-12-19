const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

describe('ChatGPT fresh chat preparation', function () {
  this.timeout(30000);
  let browser, page, prepareFreshChat, navigations;
  const home = 'https://chatgpt.com/';
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  before(async function () {
    ({ prepareFreshChat } = await import('../src/textgenhub/webui/chatgpt/lib/conversation-scope.js'));
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  });
  beforeEach(async function () {
    page = await browser.newPage();
    navigations = [];
    await page.setRequestInterception(true);
    page.on('request', request => {
      if (request.isNavigationRequest()) navigations.push(request.url());
      const transcript = request.url().includes('/c/') ? '<div data-conversation-role="user">Old turn</div>' : '';
      request.respond({ status: 200, contentType: 'text/html', body:
        `<main>${transcript}<textarea id="prompt-textarea"></textarea></main><a href="/c/${id}">History</a>` });
    });
  });
  afterEach(async function () { if (page) await page.close(); });
  after(async function () { if (browser) await browser.close(); });
  it('navigates from an existing conversation to an empty home and records history IDs', async function () {
    await page.goto(home + 'c/' + id);
    const prior = new Set();
    await prepareFreshChat(page, prior);
    assert.equal(page.url(), home);
    assert.ok(prior.has(id));
    assert.equal(await page.$('[data-conversation-role]'), null);
  });
  it('reuses an empty homepage and refuses to overwrite drafts', async function () {
    await page.goto(home);
    const count = navigations.length;
    await prepareFreshChat(page, new Set());
    assert.equal(navigations.length, count);
    await page.$eval('#prompt-textarea', el => { el.value = 'draft'; });
    await assert.rejects(prepareFreshChat(page, new Set()), /unsubmitted draft/);
    assert.equal(await page.$eval('#prompt-textarea', el => el.value), 'draft');
  });
});
