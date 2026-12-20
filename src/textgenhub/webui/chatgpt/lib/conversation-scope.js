import fs from 'node:fs';
import path from 'node:path';

const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const HOME = 'https://chatgpt.com/';
const nav = { waitUntil: 'networkidle2', timeout: 15000 };

function conversationId(url) {
  const match = /^https:\/\/chatgpt\.com\/c\/([a-f0-9-]+)$/i.exec(url);
  return match && ID.test(match[1]) ? match[1] : null;
}

export function readConversationScope(file) {
  if (!path.isAbsolute(file)) throw new Error('Scope path must be absolute');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const scope = JSON.parse(raw);
  if (!scope || !Number.isSafeInteger(scope.sessionIndex) || scope.sessionIndex < 0 ||
      typeof scope.conversationId !== 'string' || !ID.test(scope.conversationId)) {
    throw new Error('Invalid conversation scope');
  }
  return scope;
}

export function writeConversationScope(file, scope) {
  const temporary = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(scope), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export async function prepareFreshChat(page, priorIds, { reuse = true } = {}) {
  const current = new URL(page.url());
  const atHome = current.origin === 'https://chatgpt.com' && current.pathname === '/' && !current.search;
  if (reuse) {
    const draft = await page.evaluate(() => [...document.querySelectorAll(
      '#prompt-textarea, textarea, [contenteditable="true"][role="textbox"]'
    )].some(el => (el.value || el.textContent || '').trim()));
    if (draft) throw new Error('Current chat contains an unsubmitted draft; refusing to overwrite it');
  }
  const empty = () => !document.querySelector(
    'main article, main [data-message-author-role], main [data-conversation-role], main [data-turn-transcript]'
  );
  if (!reuse || !atHome || !await page.evaluate(empty)) await page.goto(HOME, nav);
  if (page.url() !== HOME) throw new Error('Could not open a fresh ChatGPT homepage');
  await page.waitForSelector('#prompt-textarea, textarea, [contenteditable="true"][role="textbox"]', { visible: true, timeout: 15000 });
  const fresh = await page.evaluate(() => !document.querySelector(
    'main article, main [data-message-author-role], main [data-conversation-role], main [data-turn-transcript]'
  ) && ![...document.querySelectorAll('#prompt-textarea, textarea, [contenteditable="true"][role="textbox"]')]
    .some(el => (el.value || el.textContent || '').trim()));
  if (!fresh) throw new Error('ChatGPT homepage is not empty');
  const ids = await page.evaluate(() => [...document.querySelectorAll('a[href]')]
    .filter(a => a.origin === location.origin && /^\/c\/[a-f0-9-]+$/i.test(a.pathname))
    .map(a => a.pathname.slice(3)));
  for (const id of ids) priorIds.add(id);
}

export async function prepareScopedChat(page, scope, priorIds) {
  if (scope) {
    // An explicit ID is the only permitted continuation, even after a browser restart.
    const expected = HOME + 'c/' + scope.conversationId;
    if (page.url() !== expected) await page.goto(expected, nav);
    if (page.url() === expected) {
      // Verify that the existing conversation actually loaded, not an empty/error page.
      try {
        await page.waitForSelector('main [data-message-author-role="assistant"]', { timeout: 10000 });
        if (page.url() === expected) return scope.conversationId;
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
      }
    }
    // Never silently fork an existing caller-owned conversation.
    throw new Error('Scoped conversation could not be restored; explicit new scope required');
  }
  await prepareFreshChat(page, priorIds, { reuse: false });
  return null;
}

export function verifyScopedResponse(url, resumedId, priorIds) {
  const id = conversationId(url);
  if (!id || (resumedId ? id !== resumedId : priorIds.has(id))) {
    throw new Error('Scoped conversation identity could not be verified');
  }
  return id;
}
