const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

describe('Combined persistent transport boundaries', function () {
  this.timeout(120000);
  const cli = path.resolve('src/textgenhub/webui/chatgpt/conversation_cli.js');
  const loader = require('node:url').pathToFileURL(path.resolve('tests/fixtures/browser-loader.mjs')).href;
  const preload = path.resolve('tests/fixtures/crash-before-commit.cjs');
  const ids = ['01234567-89ab-cdef-0123-456789abcdef', '11234567-89ab-cdef-0123-456789abcdef'];
  let dir, remote, registry, env, handles;
  const args = (...rest) => ['--require', preload, '--loader', loader, cli, ...rest];
  function run(parts, input = '', fault = '') {
    return spawnSync(process.execPath, args(...parts), {
      env: { ...env, TGH_TEST_FAULT: fault }, input, encoding: 'utf8'
    });
  }
  function ok(parts, input = '') {
    const child = run(parts, input);
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout.trim().split('\n').at(-1));
  }
  const initial = () => [{ role: 'user', text: 'prior request' }, { role: 'assistant', text: 'prior answer', finished: true }];
  const read = () => JSON.parse(fs.readFileSync(remote, 'utf8'));
  const write = data => fs.writeFileSync(remote, JSON.stringify(data));
  const submit = (handle, id) => ['submit', '--handle', handle, '--request-id', id];
  const status = (handle, id) => ['status', '--handle', handle, '--request-id', id, '--stable-ms', '0'];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-boundary-'));
    remote = path.join(dir, 'remote.json');
    registry = path.join(dir, 'registry.json');
    const profile = path.join(dir, 'profile');
    const sessionDir = process.platform === 'win32' ? path.join(dir, 'textgenhub') :
      path.join(dir, '.local', 'share', 'textgenhub');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, 'sessions.json'), JSON.stringify({
      sessions: [{ index: 0, debugPort: 19222, userDataDir: profile, accountKey: 'test-account' },
        { index: 1, debugPort: 19223, userDataDir: profile + '-2', accountKey: 'test-account' }]
    }));
    env = { ...process.env, LOCALAPPDATA: dir, HOME: dir, TEXTGENHUB_CONVERSATIONS: registry,
      TGH_TEST_REMOTE: remote, TGH_TEST_PROFILE: profile };
    write({ chats: Object.fromEntries(ids.map(id => [id, initial()])), submissions: 0 });
    handles = ids.map(id => ok(['attach', '--id', id]).handle);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('persists an untimed provider refusal across restarts and aliases without submitting', () => {
    const alias = ok(['attach', '--id', ids[0]]).handle;
    write({ ...read(), chatBlock: { retryTime: null } });
    const first = run(submit(handles[0], 'r1'), 'first');
    assert.notEqual(first.status, 0);
    const error = JSON.parse(first.stderr.trim().split('\n').at(-1));
    assert.equal(error.reason, 'provider_chat_open_block');
    assert.equal(error.requiresConfirmation, true);
    write({ ...read(), chatBlock: null });
    const blocked = run(submit(alias, 'r2'), 'second');
    assert.equal(JSON.parse(blocked.stderr.trim().split('\n').at(-1)).reason, 'provider_chat_open_block');
    assert.equal(read().submissions, 0);
    assert.notEqual(run(['chat-block-clear', '--handle', alias]).status, 0);
    assert.equal(ok(['chat-block-clear', '--handle', alias, '--confirm-chat-available']).cleared, true);
    assert.equal(ok(submit(handles[0], 'r3'), 'third').state, 'submitted');
    assert.equal(read().submissions, 1);
  });

  it('holds monitoring without replay and preserves the outstanding request', () => {
    ok(submit(handles[0], 'r1'), 'first');
    write({ ...read(), chatBlock: { retryTime: null } });
    const blocked = ok(status(handles[0], 'r1'));
    assert.equal(blocked.state, 'conversation_unavailable');
    assert.equal(blocked.reason, 'provider_chat_open_block');
    assert.equal(blocked.requiresConfirmation, true);
    const saved = JSON.parse(fs.readFileSync(registry)).conversations[handles[0]].requests.r1;
    assert.equal(saved.state, 'submitted');
    write({ ...read(), chatBlock: null });
    assert.equal(ok(status(handles[0], 'r1')).reason, 'provider_chat_open_block');
    ok(['chat-block-clear', '--handle', handles[0], '--confirm-chat-available']);
    assert.equal(ok(status(handles[0], 'r1')).state, 'completed');
    assert.equal(read().submissions, 1);
  });

  it('honors provider retry times without opening the chat again', async () => {
    const { chatBlockHold, activeChatHold } = await import('../src/textgenhub/webui/chatgpt/lib/chat-open-block.js');
    const now = new Date(2026, 0, 1, 21, 40, 0).getTime();
    const hold = chatBlockHold({ retryTime: '9:43:29 PM' }, now);
    assert.equal(hold.retryAt, new Date(2026, 0, 1, 21, 43, 29).getTime());
    assert.equal(activeChatHold(hold, now).retryAfterMs, 209000);
    assert.equal(activeChatHold(hold, hold.retryAt), null);
    assert.equal(activeChatHold(chatBlockHold({ retryTime: 'invalid' }, now), now).requiresConfirmation, true);
    assert.equal(new Date(chatBlockHold({ retryTime: '9:00 PM' }, now).retryAt).getDate(), 2);
    write({ ...read(), chatBlock: { retryTime: '23:59' } });
    // Use a future local time independent of the current test time.
    const future = new Date(Date.now() + 120000);
    const time = String(future.getHours()).padStart(2, '0') + ':' + String(future.getMinutes()).padStart(2, '0') + ':' + String(future.getSeconds()).padStart(2, '0');
    write({ ...read(), chatBlock: { retryTime: time } });
    assert.notEqual(run(submit(handles[0], 'r1'), 'first').status, 0);
    write({ ...read(), chatBlock: null });
    assert.notEqual(run(['chat-block-clear', '--handle', handles[0], '--confirm-chat-available']).status, 0);
    assert.notEqual(run(submit(handles[0], 'r2'), 'second').status, 0);
    assert.equal(read().submissions, 0);
  });

  it('reconciles an actual process death after remote submit without replay or contamination', () => {
    const child = run(submit(handles[0], 'r1'), 'first', 'after-submit');
    assert.equal(child.status, 77, child.stderr);
    assert.equal(read().submissions, 1);
    const saved = JSON.parse(fs.readFileSync(registry)).conversations[handles[0]].requests.r1;
    assert.equal(saved.state, 'submission_outcome_uncertain');
    assert.notEqual(run(submit(handles[0], 'r1'), 'first').status, 0);
    assert.equal(ok(status(handles[0], 'r1')).state, 'completed');
    assert.equal(ok(['retrieve', '--handle', handles[0], '--request-id', 'r1']).response, 'answer:first');
    assert.equal(read().submissions, 1);
    assert.deepEqual(read().chats[ids[1]], initial());
  });

  it('recovers a response extracted just before the completion rename', () => {
    ok(submit(handles[0], 'r1'), 'first');
    const child = run(status(handles[0], 'r1'), '', 'before-completion-commit');
    assert.equal(child.status, 78, child.stderr);
    assert.notEqual(JSON.parse(fs.readFileSync(registry)).conversations[handles[0]].requests.r1.state, 'completed');
    assert.equal(ok(status(handles[0], 'r1')).state, 'completed');
    assert.equal(ok(['retrieve', '--handle', handles[0], '--request-id', 'r1']).response, 'answer:first');
    assert.equal(read().submissions, 1);
  });

  it('revalidates legacy cached completions before delivering them', () => {
    ok(submit(handles[0], 'r1'), 'first');
    assert.equal(ok(status(handles[0], 'r1')).state, 'completed');
    const saved = JSON.parse(fs.readFileSync(registry, 'utf8'));
    delete saved.conversations[handles[0]].requests.r1.completionEvidence;
    fs.writeFileSync(registry, JSON.stringify(saved));
    const data = read();
    data.chats[ids[0]].at(-1).finished = false;
    write(data);
    const result = ok(['retrieve', '--handle', handles[0], '--request-id', 'r1']);
    assert.equal(result.state, 'submission_outcome_uncertain');
    assert.equal(result.response, undefined);
    data.chats[ids[0]].at(-1).finished = true;
    write(data);
    assert.equal(ok(status(handles[0], 'r1')).state, 'completed');
    assert.equal(ok(['retrieve', '--handle', handles[0], '--request-id', 'r1']).response, 'answer:first');
    assert.equal(read().submissions, 1);
  });

  it('releases a proven pre-submission failure without permitting request replay', () => {
    const child = run(submit(handles[0], 'r1'), 'first', 'composer-failure');
    assert.notEqual(child.status, 0);
    const saved = JSON.parse(fs.readFileSync(registry)).conversations[handles[0]].requests.r1;
    assert.equal(saved.state, 'failed');
    assert.equal(saved.lastObservation.reason, 'pre_submission_failed');
    assert.equal(read().submissions, 0);
    assert.notEqual(run(submit(handles[0], 'r1'), 'first').status, 0);
    assert.equal(ok(submit(handles[0], 'r2'), 'second').state, 'submitted');
    assert.equal(read().submissions, 1);
  });

  it('does not replay a crash before the actual submit when outcome is uncertain', () => {
    assert.equal(run(submit(handles[0], 'r1'), 'first', 'before-submit').status, 76);
    assert.equal(read().submissions, 0);
    assert.equal(ok(status(handles[0], 'r1')).state, 'submission_outcome_uncertain');
    assert.notEqual(run(submit(handles[0], 'r1'), 'first').status, 0);
    assert.equal(read().submissions, 0);
  });

  it('confirms an unrecorded request only against the exact addressed transcript', () => {
    const check = id => ['confirm-unsubmitted', '--handle', handles[0], '--request-id', id];
    assert.equal(ok(check('r1'), 'first').confirmedUnsubmitted, true);
    ok(submit(handles[0], 'r1'), 'first');
    assert.equal(ok(check('r1'), 'different').confirmedUnsubmitted, false);
    assert.equal(ok(check('r2'), 'first').confirmedUnsubmitted, false);
    assert.equal(ok(check('r2'), 'different').confirmedUnsubmitted, true);
    assert.equal(read().submissions, 1);
  });

  it('recovers a newly created conversation only with its exact original prompt and identity', () => {
    const handle = ok(['create', '--session', '0']).handle;
    const id = '21234567-89ab-cdef-0123-456789abcdef';
    const child = spawnSync(process.execPath, args(...submit(handle, 'new')), {
      env: { ...env, TGH_TEST_FAULT: 'after-submit', TGH_TEST_NEW_ID: id }, input: 'first', encoding: 'utf8'
    });
    assert.equal(child.status, 77);
    const recover = ['recover-created', '--handle', handle, '--request-id', 'new', '--id', id];
    assert.notEqual(run(recover, 'different').status, 0);
    assert.equal(ok(recover, 'first').conversationId, id);
    assert.equal(ok(status(handle, 'new')).state, 'completed');
    assert.equal(read().submissions, 1);
  });

  it('keeps partial generation pending and refuses wrong navigation and inaccessible targets', () => {
    ok(submit(handles[0], 'r1'), 'first');
    const data = read();
    data.generating = true;
    data.chats[ids[0]][data.chats[ids[0]].length - 1] = { role: 'assistant', text: 'partial', finished: false };
    write(data);
    assert.equal(ok(status(handles[0], 'r1')).state, 'generating');
    write({ ...data, navigateTo: 'https://chatgpt.com/c/' + ids[1] });
    assert.notEqual(ok(status(handles[0], 'r1')).state, 'completed');
    write({ ...data, navigateTo: null, inaccessible: ids[0] });
    const later = spawnSync(process.execPath, args(...status(handles[0], 'r1')), {
      env: { ...env, TGH_TEST_CLOCK_OFFSET: '60000' }, encoding: 'utf8'
    });
    assert.equal(later.status, 0, later.stderr);
    assert.equal(JSON.parse(later.stdout.trim().split('\n').at(-1)).state, 'conversation_unavailable');
    assert.equal(read().submissions, 1);
    assert.deepEqual(read().chats[ids[1]], initial());
  });

  it('reports an unowned uncertain browser lock without changing the request or replaying', () => {
    ok(submit(handles[0], 'r1'), 'first');
    const sessionDir = process.platform === 'win32' ? path.join(dir, 'textgenhub') :
      path.join(dir, '.local', 'share', 'textgenhub');
    const lock = path.join(sessionDir, 'sessions.json.19222.lock');
    const row = { schema_version: 1, owner: '12345678-1234-1234-1234-123456789abc', pid: 2147483647,
      phase: 'acquired', observed_ms: Date.now() };
    fs.writeFileSync(lock, JSON.stringify(row) + '\n' + JSON.stringify({ ...row, phase: 'submission_uncertain' }) + '\n');
    const before = JSON.parse(fs.readFileSync(registry)).conversations[handles[0]].requests.r1;
    const result = ok(status(handles[0], 'r1'));
    assert.equal(result.reason, 'browser_lock_unowned');
    const after = JSON.parse(fs.readFileSync(registry)).conversations[handles[0]];
    assert.deepEqual(after.requests.r1, before);
    assert.equal(after.breaker, undefined);
    assert.equal(fs.existsSync(lock), true);
    assert.equal(read().submissions, 1);
  });

  it('reconnects after transport failure without a second submission', () => {
    ok(submit(handles[0], 'r1'), 'first');
    const offline = spawnSync(process.execPath, args(...status(handles[0], 'r1')), {
      env: { ...env, TGH_TEST_OFFLINE: '1' }, encoding: 'utf8'
    });
    assert.equal(offline.status, 0, offline.stderr);
    assert.equal(JSON.parse(offline.stdout.trim().split('\n').at(-1)).state, 'service_unavailable');
    const online = spawnSync(process.execPath, args(...status(handles[0], 'r1')), {
      env: { ...env, TGH_TEST_CLOCK_OFFSET: '60000' }, encoding: 'utf8'
    });
    assert.equal(online.status, 0, online.stderr);
    assert.equal(JSON.parse(online.stdout.trim().split('\n').at(-1)).state, 'completed');
    assert.equal(read().submissions, 1);
  });

  it('retries an exclusive open when the competing lock has already disappeared', () => {
    const child = run(submit(handles[0], 'r1'), 'first', 'lock-release-race');
    assert.equal(child.status, 0, child.stderr);
    assert.equal(read().submissions, 1);
  });

  it('serializes competing submissions and allows an independent conversation', async () => {
    function asyncRun(parts, input) {
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args(...parts), { env });
        let out = '', err = '';
        child.stdout.on('data', b => out += b);
        child.stderr.on('data', b => err += b);
        child.on('error', reject);
        child.on('close', code => resolve({ code, out, err }));
        child.stdin.end(input);
      });
    }
    const results = await Promise.all([
      asyncRun(submit(handles[0], 'one'), 'first'),
      asyncRun(submit(handles[0], 'two'), 'second'),
      asyncRun(submit(handles[1], 'three'), 'independent')
    ]);
    assert.equal(results.slice(0, 2).filter(r => r.code === 0).length, 1);
    assert.equal(results[2].code, 0, results[2].err);
    assert.equal(read().submissions, 2);
    assert.equal(read().chats[ids[0]].filter(t => t.role === 'user' && t.text !== 'prior request').length, 1);
    assert.equal(read().chats[ids[1]].at(-2).text, 'independent');
  });

  it('detects a duplicated remote turn without claiming completion', () => {
    ok(submit(handles[0], 'r1'), 'first');
    const data = read();
    data.chats[ids[0]].push({ role: 'user', text: 'first' });
    write(data);
    const result = ok(status(handles[0], 'r1'));
    assert.equal(result.reason, 'duplicate_user_turn');
    assert.notEqual(result.state, 'completed');
    const list = ok(['list']);
    assert.equal(list.conversations.find(c => c.handle === handles[0]).requests[0].observedUserTurnCount, 2);
    assert.equal(read().submissions, 1);
  });

  for (const problem of ['authentication_required', 'usage_limit_reached']) {
    it('propagates ' + problem + ' to another conversation until explicitly cleared', () => {
      ok(submit(handles[0], 'r1'), 'first');
      write({ ...read(), problem });
      assert.equal(ok(status(handles[0], 'r1')).state, problem);
      const blocked = run(submit(handles[1], 'r2'), 'second');
      assert.notEqual(blocked.status, 0);
      assert.equal(JSON.parse(blocked.stderr.trim().split('\n').at(-1)).state, problem);
      assert.equal(read().submissions, 1);
      assert.notEqual(run(['restriction-clear', '--session', '0']).status, 0);
      write({ ...read(), problem: null });
      assert.equal(ok(['restriction-clear', '--session', '0', '--confirm-provider-available']).cleared, true);
      ok(submit(handles[1], 'r2'), 'second');
      assert.equal(read().submissions, 2);
      assert.equal(read().chats[ids[0]].at(-2).text, 'first');
      assert.equal(read().chats[ids[1]].at(-2).text, 'second');
    });
  }
  it('propagates restrictions across configured profiles for the same account', () => {
    const other = ok(['attach', '--id', ids[1], '--session', '1']).handle;
    ok(submit(handles[0], 'r1'), 'first');
    write({ ...read(), problem: 'usage_limit_reached' });
    assert.equal(ok(status(handles[0], 'r1')).state, 'usage_limit_reached');
    write({ ...read(), problem: null });
    assert.notEqual(run(submit(other, 'r2'), 'second').status, 0);
    assert.equal(read().submissions, 1);
    ok(['restriction-clear', '--session', '1', '--confirm-provider-available']);
    ok(submit(other, 'r2'), 'second');
    assert.equal(read().submissions, 2);
  });
});
