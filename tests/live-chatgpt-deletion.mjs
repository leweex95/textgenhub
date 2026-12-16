// Real authenticated UI regression, intentionally excluded from unit CI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { connectToExistingChrome, launchControlledChromium, ensureLoggedIn, sendPrompt } from '../src/textgenhub/webui/chatgpt/lib/index.js';

const exec = promisify(execFile);
const sessionFile = path.join(process.env.LOCALAPPDATA, 'textgenhub', 'sessions.json');
const registry = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
const index = registry.metadata?.last_active_session_index ?? registry.default_session ?? registry.sessions[0].index;
const session = registry.sessions.find(s => s.index === index);
assert.ok(session, 'An authenticated TextGenHub session is required');
const browserURL = 'http://127.0.0.1:' + (session.debugPort || 9222);
const cli = path.resolve('src/textgenhub/webui/chatgpt/chatgpt_cli.js');
const root = 'https://chatgpt.com/';
let browser, page, original, sentinel, sentinelDeleted = false;
const idFromUrl = url => /^\/c\/([a-f0-9-]+)$/i.exec(new URL(url).pathname)?.[1];
async function command(...args) {
  try {
    const { stdout } = await exec(process.execPath, [cli, '--session', String(index), ...args], { timeout: 240000, maxBuffer: 8 * 1024 * 1024 });
    return stdout.split(/\r?\n/).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  } catch (error) {
    // Only the test's own prompt is passed to the subprocess.
    throw new Error('Deletion CLI failed: ' + (error.stderr || error.message) + '\n' + (error.stdout || '').split(/\r?\n/).filter(line => /"event":"(response_received|chat_deleted|prompt_sent|error)"/.test(line)).join('\n'));
  }
}
async function fresh() {
  await page.goto(root, { waitUntil: 'networkidle2' });
  assert.equal(new URL(page.url()).pathname, '/');
  await ensureLoggedIn(page);
}
async function historyContains(id) {
  return page.evaluate(id => [...document.querySelectorAll('a[href]')].some(a => a.origin === location.origin && a.pathname === '/c/' + id), id);
}
async function assertGone(id) {
  await fresh();
  // Verify a known surviving history item has loaded before checking absence.
  if (sentinel && !sentinelDeleted) {
    await page.waitForFunction(id => [...document.querySelectorAll('a[href]')].some(a => a.origin === location.origin && a.pathname === '/c/' + id), { timeout: 20000 }, sentinel);
  }
  assert.equal(await historyContains(id), false, 'Deleted item still exists after full navigation');
  await page.goto(root + 'c/' + id, { waitUntil: 'networkidle2' });
  await page.waitForFunction(id => location.pathname !== '/c/' + id ||
    /unable to load conversation|conversation (not found|unavailable)|could not load conversation|conversation does not exist/i.test(document.body.innerText),
    { timeout: 20000 }, id);
  console.log('PASS: deleted conversation is absent after reload and cannot be reopened');
}
try {
  try {
    ({ browser, page } = await connectToExistingChrome({ browserURL }));
  } catch {
    ({ browser, page } = await launchControlledChromium({ userDataDir: session.userDataDir, debugPort: session.debugPort || 9222, headless: false }));
  }
  original = page.url();
  const endpoint = browser.wsEndpoint();
  await fresh();
  const marker = 'TextGenHub test sentinel ' + randomUUID();
  await sendPrompt(page, marker + '. Reply with only the digit 5.', false, 120, null, null, 2);
  sentinel = idFromUrl(page.url());
  assert.ok(sentinel, 'Sentinel chat did not receive an ID');
  await page.waitForFunction(id => [...document.querySelectorAll('a[href]')].some(a => a.origin === location.origin && a.pathname === '/c/' + id), { timeout: 20000 }, sentinel);
  console.log('PASS: created a real persistent test conversation');
  const initialPageCount = (await browser.pages()).length;
  for (let i = 0; i < 2; i++) {
    const events = await command('--prompt', 'What is 5 + 0? Reply with only the digit.', '--max-trials', '1');
    const deletion = events.find(e => e.event === 'chat_deleted');
    const response = events.find(e => typeof e.response === 'string');
    assert.equal(response?.response.trim(), '5');
    assert.ok(deletion?.conversationId && deletion.conversationId !== sentinel);
    assert.ok(events.some(e => e.event === 'session_kept_open'));
    assert.equal((await browser.pages()).length, initialPageCount, 'Browser tab count changed');
    assert.equal((await (await fetch(browserURL + '/json/version')).json()).webSocketDebuggerUrl, endpoint);
    console.log('PASS: automatic deletion returned the response and reused the same browser');
    await assertGone(deletion.conversationId);
    await page.goto(root + 'c/' + sentinel, { waitUntil: 'networkidle2' });
    await page.waitForFunction(marker => document.querySelector('main')?.innerText.includes(marker), { timeout: 20000 }, marker);
    console.log('PASS: original test conversation remains accessible with its content intact');
  }
  const events = await command('--delete-conversation', sentinel);
  assert.ok(events.some(e => e.event === 'chat_deleted' && e.conversationId === sentinel));
  sentinelDeleted = true;
  await assertGone(sentinel);
  console.log('PASS: explicit deletion by exact conversation UUID');
} finally {
  if (sentinel && !sentinelDeleted) {
    try { await command('--delete-conversation', sentinel); } catch { console.error('Test sentinel cleanup failed'); }
  }
  if (page && original) {
    try { await page.goto(original, { waitUntil: 'networkidle2' }); } catch { /* browser may be unavailable */ }
  }
  if (browser) await browser.disconnect();
}
