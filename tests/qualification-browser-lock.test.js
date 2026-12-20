const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
describe('qualification browser interruption lock', () => {
  let dir, lock, registry;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-qualification-lock-'));
    lock = path.join(dir, 'browser.lock'); registry = path.join(dir, 'registry.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  it('waits for an active operation to release its lock', async () => {
    const { acquireAttemptLock } = await import('../src/textgenhub/webui/chatgpt/lib/attempt-lock.js');
    const { acquireQualificationLock } = await import('../src/textgenhub/webui/chatgpt/lib/qualification-browser-lock.js');
    const active = acquireAttemptLock(lock);
    active.mark('submission_uncertain');
    const release = setTimeout(() => { active.mark('finished'); active.releaseIfSafe(); }, 40);
    try {
      const acquired = await acquireQualificationLock(lock, registry, { timeoutMs: 1000, intervalMs: 10 });
      assert.equal(acquired.releaseIfSafe(), true);
    } finally { clearTimeout(release); }
  });
  it('refuses an unowned or malformed journal after a bounded wait', async () => {
    const { acquireQualificationLock } = await import('../src/textgenhub/webui/chatgpt/lib/qualification-browser-lock.js');
    fs.writeFileSync(lock, 'unverifiable');
    await assert.rejects(acquireQualificationLock(lock, registry, { timeoutMs: 30, intervalMs: 5 }), /busy_or_unowned/);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'unverifiable');
  });
});
