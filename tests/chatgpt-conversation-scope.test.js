import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readConversationScope, writeConversationScope, prepareScopedChat, verifyScopedResponse } from '../src/textgenhub/webui/chatgpt/lib/conversation-scope.js';

const home = 'https://chatgpt.com/';
const a = '11111111-1111-1111-1111-111111111111';
const b = '22222222-2222-2222-2222-222222222222';
function mockPage(initial, missing = false) {
  let url = initial;
  const visits = [];
  return { visits, url: () => url, goto: async next => { visits.push(next); url = next; },
    waitForSelector: async () => { if (missing) { const e = new Error(); e.name = 'TimeoutError'; throw e; } },
    evaluate: async fn => String(fn).includes('querySelectorAll(\'a[href]\')') ? [a] : true };
}

test('fresh task starts at home and rejects an old conversation', async () => {
  const page = mockPage(home + 'c/' + a);
  const prior = new Set([a]);
  assert.equal(await prepareScopedChat(page, null, prior), null);
  assert.deepEqual(page.visits, [home]);
  assert.throws(() => verifyScopedResponse(home + 'c/' + a, null, prior));
  assert.equal(verifyScopedResponse(home + 'c/' + b, null, prior), b);
});

test('same scope resumes exact conversation even from another task tab', async () => {
  const page = mockPage(home + 'c/' + b);
  assert.equal(await prepareScopedChat(page, { conversationId: a }, new Set()), a);
  assert.deepEqual(page.visits, [home + 'c/' + a]);
  assert.throws(() => verifyScopedResponse(home + 'c/' + b, a, new Set()));
});

test('missing conversation falls back before submission', async () => {
  const page = mockPage(home + 'c/' + a, true);
  const prior = new Set();
  assert.equal(await prepareScopedChat(page, { conversationId: a }, prior), null);
  assert.ok(prior.has(a));
  assert.deepEqual(page.visits, [home]);
});

test('scope files isolate runs and malformed state fails closed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-scope-'));
  try {
    const first = path.join(dir, 'first.json'), second = path.join(dir, 'second.json');
    assert.equal(readConversationScope(first), null);
    writeConversationScope(first, { sessionIndex: 0, conversationId: a });
    assert.deepEqual(readConversationScope(first), { sessionIndex: 0, conversationId: a });
    assert.equal(readConversationScope(second), null);
    writeConversationScope(first, { sessionIndex: 0, conversationId: b });
    assert.equal(readConversationScope(first).conversationId, b);
    fs.writeFileSync(second, '{}');
    assert.throws(() => readConversationScope(second));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
