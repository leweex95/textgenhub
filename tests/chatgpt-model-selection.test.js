const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

describe('ChatGPT model selection', function () {
  this.timeout(30000);
  let browser, page, selectChatGPTModel, validateModelSelection;
  before(async function () {
    ({ selectChatGPTModel, validateModelSelection } = await import('../src/textgenhub/webui/chatgpt/lib/model-selection.js'));
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    page = await browser.newPage();
  });
  after(async function () { if (browser) await browser.close(); });
  beforeEach(async function () {
    await page.close();
    page = await browser.newPage();
    await page.setContent(`<button aria-label="Select ChatGPT model" id="picker"></button><div id="menu"></div>
      <script>
        let model = '6.2 Sol', level = 2;
        const levels = ['Low', 'Medium', 'High', 'Extra high'];
        const picker = document.querySelector('#picker'), menu = document.querySelector('#menu');
        function render() { picker.innerText = model + '\\n' + levels[level]; }
        function main() {
          menu.innerHTML = '<button role="menuitem" id="models">Select model</button>' +
            '<div role="status">' + levels[level] + ', ' + (level+1) + ' of 4.</div>' +
            '<button role="menuitem" aria-label="Power" id="power">Power</button>';
          document.querySelector('#models').onclick = () => {
            menu.innerHTML = '<button role="menuitemradio">GPT-6.2 Sol</button><button role="menuitemradio">GPT-6 Luna</button>';
            menu.querySelectorAll('button').forEach(b => b.onclick = () => { model = b.innerText.replace(/^GPT-/, ''); render(); main(); });
          };
          document.querySelector('#power').onkeydown = e => {
            if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
            e.preventDefault(); level = Math.max(0, Math.min(3, level + (e.key === 'ArrowRight' ? 1 : -1)));
            menu.querySelector('[role=status]').innerText = levels[level] + ', ' + (level+1) + ' of 4.'; render();
          };
        }
        picker.onclick = main;
        document.addEventListener('keydown', e => { if (e.key === 'Escape') menu.innerHTML = ''; });
        render();
      </script>`);
  });
  it('selects and verifies the requested model and effort', async function () {
    await selectChatGPTModel(page, { model: 'GPT-6 Luna', effort: 'Medium' });
    assert.match(await page.$eval('#picker', el => el.innerText), /6 Luna\s+Medium/);
  });
  it('fails closed or returns a warning for an unavailable model', async function () {
    await assert.rejects(selectChatGPTModel(page, { model: 'GPT-99 Unknown' }), /model_unavailable/);
    const result = await selectChatGPTModel(page, { model: 'GPT-99 Unknown', failureMode: 'warn' });
    assert.match(result.warning, /model_unavailable/);
  });
  it('restores the original effort when a level is unavailable', async function () {
    await assert.rejects(selectChatGPTModel(page, { effort: 'Impossible' }), /effort_unavailable/);
    assert.match(await page.$eval('#picker', el => el.innerText), /High/);
  });
  it('validates input even in warning mode', function () {
    assert.throws(() => validateModelSelection('', null, 'warn'), TypeError);
    assert.throws(() => validateModelSelection(null, null, 'ignore'), TypeError);
    const cli = path.join(__dirname, '../src/textgenhub/webui/chatgpt/chatgpt_cli.js');
    const result = spawnSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', cli, '--prompt', 'test', '--selection-failure', 'ignore'], { encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /selection failure mode/);
  });
});
