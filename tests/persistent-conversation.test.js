const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

describe('Persistent conversation metadata', function () {
  let conversationStore, acquireAttemptLock;
  before(async function () {
    conversationStore = await import('../src/textgenhub/webui/chatgpt/lib/conversation-store.js');
    ({ acquireAttemptLock } = await import('../src/textgenhub/webui/chatgpt/lib/attempt-lock.js'));
  });
  it('attaches by exact ChatGPT ID/URL and rejects unrelated domains', function () {
    const id = '01234567-89ab-cdef-0123-456789abcdef';
    assert.equal(conversationStore.conversationIdFrom(id), id);
    assert.equal(conversationStore.conversationIdFrom(`https://chatgpt.com/c/${id}`), id);
    assert.equal(conversationStore.conversationIdFrom(`https://example.com/c/${id}`), null);
    assert.throws(() => conversationStore.attachHandle({ conversations: {} }, `https://example.com/c/${id}`), /URL or UUID/);
  });
  it('persists outstanding metadata across reload and refuses replay', function () {
    const registry = { conversations: {} };
    const item = conversationStore.attachHandle(registry, '01234567-89ab-cdef-0123-456789abcdef', 2);
    conversationStore.beginRequest(item, 'request-1', 4);
    const restarted = JSON.parse(JSON.stringify(registry));
    const saved = restarted.conversations[item.handle];
    assert.equal(saved.requests['request-1'].status, 'uncertain');
    assert.equal(saved.session, 2);
    assert.throws(() => conversationStore.beginRequest(saved, 'request-1', 4), /uncertain/);
  });
  it('validates exact identity and permits only one outstanding request', function () {
    const item = conversationStore.createHandle({ conversations: {} });
    assert.equal(item.conversationId, null);
    conversationStore.assertIdentity(item, '01234567-89ab-cdef-0123-456789abcdef');
    item.conversationId = '01234567-89ab-cdef-0123-456789abcdef';
    assert.throws(() => conversationStore.assertIdentity(item, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), /identity/);
    conversationStore.beginRequest(item, 'one', 0);
    item.requests.one.status = 'submitted';
    assert.throws(() => conversationStore.beginRequest(item, 'two', 1), /outstanding/);
    item.requests.one.status = 'complete';
    assert.equal(conversationStore.beginRequest(item, 'two', 1).status, 'uncertain');
  });
  it('rejects a transcript captured after navigation to a different conversation', function () {
    const id = '01234567-89ab-cdef-0123-456789abcdef';
    const item = { conversationId: id };
    assert.equal(conversationStore.snapshotMatchesIdentity(item, 'https://chatgpt.com/c/' + id), true);
    assert.equal(conversationStore.snapshotMatchesIdentity(item, 'https://chatgpt.com/c/11234567-89ab-cdef-0123-456789abcdef'), false);
    assert.equal(conversationStore.snapshotMatchesIdentity(item, null), false);
    assert.equal(conversationStore.snapshotMatchesIdentity({}, 'https://chatgpt.com/'), true);
    assert.equal(conversationStore.snapshotMatchesIdentity({}, 'https://example.com/'), false);
  });
  it('uses the established browser lock for concurrency protection', function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-conv-'));
    try {
      const lockPath = path.join(dir, 'browser.lock');
      const first = acquireAttemptLock(lockPath);
      assert.throws(() => acquireAttemptLock(lockPath), /busy or has a stale lock/);
      assert.equal(first.releaseIfSafe(), true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('can finish the local submit operation while generation stays pending in the registry', function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-submit-'));
    try {
      const lock = acquireAttemptLock(path.join(dir, 'browser.lock'));
      lock.mark('submission_uncertain');
      lock.mark('finished');
      assert.equal(lock.releaseIfSafe(), true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
