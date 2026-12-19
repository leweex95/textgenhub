const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

describe('Multi-conversation isolation', function () {
  const cli = path.resolve('src/textgenhub/webui/chatgpt/conversation_cli.js');
  const ids = ['01234567-89ab-cdef-0123-456789abcdef', '11234567-89ab-cdef-0123-456789abcdef'];
  let dir, registry, env;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-multi-'));
    registry = path.join(dir, 'registry.json');
    env = { ...process.env, TEXTGENHUB_CONVERSATIONS: registry };
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  function run(...args) {
    const child = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout.trim().split('\n').at(-1));
  }
  it('preserves simultaneous registry updates and reports content-free health', async () => {
    const children = ids.map(id => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [cli, 'attach', '--id', id], { env });
      let out = '', err = '';
      child.stdout.on('data', b => out += b);
      child.stderr.on('data', b => err += b);
      child.on('error', reject);
      child.on('close', code => code ? reject(new Error(err)) : resolve(JSON.parse(out.trim())));
    }));
    const handles = await Promise.all(children);
    const list = run('list').conversations;
    assert.equal(list.length, 2);
    assert.deepEqual(new Set(list.map(c => c.handle)), new Set(handles.map(c => c.handle)));
    assert.equal(run('health').connected, 2);
    run('disconnect', '--handle', handles[0].handle);
    assert.equal(run('health').connected, 1);
    assert.equal(run('list').conversations.length, 2);
  });
  it('allows another conversation and health checks while an identity is owned', async () => {
    const a = run('attach', '--id', ids[0]).handle;
    const b = run('attach', '--id', ids[1]).handle;
    const { createHash } = require('node:crypto');
    const key = createHash('sha256').update(ids[0]).digest('hex');
    const lockPath = registry + '.conversation.' + key + '.lock';
    const lock = await import('../src/textgenhub/webui/chatgpt/lib/attempt-lock.js');
    const owner = lock.acquireAttemptLock(lockPath);
    try {
      assert.equal(run('health').conversations, 2);
      assert.equal(run('disconnect', '--handle', b).disconnected, true);
      assert.equal(run('list').conversations.find(c => c.handle === a).connected, true);
    } finally { owner.releaseIfSafe(); }
  });
  it('rejects duplicate turns and redacts diagnostic content', async () => {
    const life = await import('../src/textgenhub/webui/chatgpt/lib/request-lifecycle.js');
    const health = await import('../src/textgenhub/webui/chatgpt/lib/conversation-health.js');
    const req = life.prepareRequest({ requests: {} }, 'secret-id', 'secret prompt', []);
    assert.equal(life.inspectTurns(req, { turns: [
      { role: 'user', text: 'secret prompt' }, { role: 'user', text: 'secret prompt' }
    ] }).reason, 'duplicate_user_turn');
    assert.equal(req.observedUserTurnCount, 2);
    const summary = health.registrySummary({ conversations: { a: {
      handle: 'a', requests: { r: { state: 'completed', response: 'private answer' } }
    } } }, true);
    assert.doesNotMatch(JSON.stringify(summary), /private answer|secret prompt/);
  });
  it('rejects replay and alias conflicts using the persisted registry in fresh processes', async () => {
    const life = await import('../src/textgenhub/webui/chatgpt/lib/request-lifecycle.js');
    const a = run('attach', '--id', ids[0]).handle;
    const b = run('attach', '--id', ids[0]).handle;
    const data = JSON.parse(fs.readFileSync(registry, 'utf8'));
    const req = life.prepareRequest(data.conversations[a], 'r1', 'prompt', []);
    life.transition(req, 'submission_outcome_uncertain');
    fs.writeFileSync(registry, JSON.stringify(data));
    for (const [handle, id] of [[a, 'r1'], [b, 'r1'], [b, 'r2']]) {
      const child = spawnSync(process.execPath, [cli, 'submit', '--handle', handle, '--request-id', id], { env, encoding: 'utf8' });
      assert.notEqual(child.status, 0);
      assert.match(child.stderr, /refusing replay|outstanding/);
    }
    assert.equal(JSON.parse(fs.readFileSync(registry, 'utf8')).conversations[a].requests.r1.state, 'submission_outcome_uncertain');
  });
  it('fails closed on a truncated registry without replacing it', () => {
    fs.writeFileSync(registry, '{"conversations":');
    const child = spawnSync(process.execPath, [cli, 'attach', '--id', ids[0]], { env, encoding: 'utf8' });
    assert.notEqual(child.status, 0);
    assert.equal(fs.readFileSync(registry, 'utf8'), '{"conversations":');
  });
});
