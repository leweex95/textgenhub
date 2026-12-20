const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

describe('Gemini durable transport', function () {
  this.timeout(180000);
  let dir, remote, env;
  const cli = path.resolve('src/textgenhub/webui/gemini/conversation_cli.js');
  const loader = pathToFileURL(path.resolve('tests/fixtures/gemini-loader.mjs')).href;
  const read = () => JSON.parse(fs.readFileSync(remote, 'utf8'));
  const write = data => fs.writeFileSync(remote, JSON.stringify(data));
  function run(args, input = '', fault = '') {
    return spawnSync(process.execPath, ['--loader', loader, cli, ...args], {
      input, encoding: 'utf8', env: { ...env, TGH_GEMINI_TEST_FAULT: fault }
    });
  }
  function ok(args, input = '') {
    const result = run(args, input);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim().split('\n').at(-1));
  }
  const submit = (handle, id) => ['submit', '--handle', handle, '--request-id', id];
  const status = (handle, id) => ['status', '--handle', handle, '--request-id', id, '--stable-ms', '0'];
  function completed(handle, id) {
    const deadline = Date.now() + 30000;
    do {
      const result = ok(status(handle, id));
      if (result.state === 'completed') return result;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    } while (Date.now() < deadline);
    assert.fail('Gemini worker did not finish');
  }
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-gemini-'));
    remote = path.join(dir, 'remote.json');
    const profile = path.join(dir, 'profile');
    const sessionDir = process.platform === 'win32' ? path.join(dir, 'textgenhub') :
      path.join(dir, '.local', 'share', 'textgenhub');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, 'sessions.json'), JSON.stringify({
      sessions: [{ index: 0, debugPort: 19226, userDataDir: profile }]
    }));
    env = { ...process.env, LOCALAPPDATA: dir, HOME: dir, TEXTGENHUB_GEMINI_CONVERSATIONS: path.join(dir, 'registry.json'),
      TEXTGENHUB_CONVERSATIONS: path.join(dir, 'chatgpt-registry.json'),
      TGH_GEMINI_TEST_REMOTE: remote, TGH_GEMINI_TEST_PROFILE: profile };
    write({ sequence: 0, chats: {}, submissions: 0 });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('persists identity, rejects replays, and continues the same conversation', () => {
    const { handle } = ok(['create']);
    const first = ok(submit(handle, 'r1'), 'hello');
    assert.equal(first.state, 'submitted');
    assert.notEqual(run(submit(handle, 'r1'), 'hello').status, 0);
    assert.equal(completed(handle, 'r1').state, 'completed');
    assert.equal(ok(['retrieve', '--handle', handle, '--request-id', 'r1']).response, 'answer:hello');
    assert.equal(ok(['attach', '--id', first.conversationId]).handle, handle);
    assert.equal(ok(submit(handle, 'r2'), 'follow up').conversationId, first.conversationId);
    assert.equal(completed(handle, 'r2').state, 'completed');
    assert.equal(read().submissions, 2);
    assert.equal(Object.keys(read().chats).length, 1);
  });

  it('recovers a lost first acknowledgement without replay', () => {
    const { handle } = ok(['create']);
    assert.equal(run(submit(handle, 'r1'), 'hello', 'after-submit').status, 77);
    assert.equal(ok(status(handle, 'r1')).state, 'submission_outcome_uncertain');
    const id = Object.keys(read().chats)[0];
    const recover = ['recover-created', '--handle', handle, '--request-id', 'r1', '--id', id];
    assert.notEqual(run(recover, 'wrong').status, 0);
    assert.equal(ok(recover, 'hello').state, 'submitted');
    assert.equal(completed(handle, 'r1').state, 'completed');
    assert.equal(read().submissions, 1);
  });

  it('never retries an uncertain submission and refuses ambiguous histories', () => {
    const { handle } = ok(['create']);
    const first = ok(submit(handle, 'r1'), 'hello');
    completed(handle, 'r1');
    const interrupted = run(submit(handle, 'r2'), 'next', 'after-submit');
    assert.equal(interrupted.status, 77, interrupted.stderr);
    const data = read();
    data.chats[first.conversationId].push({ role: 'user', text: 'next' });
    write(data);
    assert.equal(ok(status(handle, 'r2')).reason, 'duplicate_user_turn');
    assert.notEqual(run(submit(handle, 'r2'), 'next').status, 0);
    assert.equal(read().submissions, 2);
  });

  it('does not complete partial or foreign transcripts', () => {
    const { handle } = ok(['create']);
    assert.equal(run(submit(handle, 'r1'), 'hello', 'after-submit').status, 77);
    const data = read();
    const id = Object.keys(data.chats)[0];
    ok(['recover-created', '--handle', handle, '--request-id', 'r1', '--id', id], 'hello');
    data.chats[id][1].finished = false;
    write(data);
    assert.notEqual(ok(status(handle, 'r1')).state, 'completed');
    write({ ...data, navigateTo: 'https://gemini.google.com/app/ffffffffffffffff' });
    assert.notEqual(run(status(handle, 'r1')).status, 0);
    assert.equal(read().submissions, 1);
  });

  it('blocks new submissions after authentication failure until explicitly cleared', () => {
    const { handle } = ok(['create']);
    write({ ...read(), problem: 'authentication_required' });
    assert.notEqual(run(submit(handle, 'r1'), 'hello').status, 0);
    write({ ...read(), problem: null });
    assert.notEqual(run(submit(handle, 'r2'), 'hello').status, 0);
    assert.notEqual(run(['restriction-clear', '--session', '0']).status, 0);
    assert.equal(ok(['restriction-clear', '--session', '0', '--confirm-provider-available']).cleared, true);
    assert.equal(ok(submit(handle, 'r2'), 'hello').state, 'submitted');
    completed(handle, 'r2');
    assert.equal(read().submissions, 1);
  });

  it('reconciles an exact dead ChatGPT browser lock before using the shared profile', () => {
    const portLock = path.join(process.platform === 'win32' ? path.join(dir, 'textgenhub') :
      path.join(dir, '.local', 'share', 'textgenhub'), 'sessions.json.19226.lock');
    const lockModule = pathToFileURL(path.resolve('src/textgenhub/webui/chatgpt/lib/attempt-lock.js')).href;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import {acquireAttemptLock} from ${JSON.stringify(lockModule)};
       const lock=acquireAttemptLock(${JSON.stringify(portLock)});
       lock.mark('submission_uncertain'); console.log(lock.owner); process.exit(0);`], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    fs.writeFileSync(env.TEXTGENHUB_CONVERSATIONS, JSON.stringify({
      conversations: { test: { requests: { r1: { lockOwner: child.stdout.trim() } } } }
    }));
    const { handle } = ok(['create']);
    assert.equal(ok(submit(handle, 'r2'), 'hello').state, 'submitted');
    completed(handle, 'r2');
    assert.equal(read().submissions, 1);
    assert(fs.readdirSync(path.dirname(portLock)).some(name => name.startsWith('sessions.json.19226.lock.persistent.')));
  });

  it('reconnects after the acknowledged worker dies without resubmitting', () => {
    const { handle } = ok(['create']);
    write({ ...read(), generating: true });
    const first = ok(submit(handle, 'r1'), 'hello');
    const registry = JSON.parse(fs.readFileSync(env.TEXTGENHUB_GEMINI_CONVERSATIONS, 'utf8'));
    const pid = registry.conversations[handle].requests.r1.workerPid;
    assert(Number.isSafeInteger(pid) && pid > 0);
    const interrupted = spawnSync(process.execPath, [
      path.resolve('scripts/interrupt_gemini_qualification.mjs'), handle, 'r1'
    ], { encoding: 'utf8', env: { ...env, TEXTGENHUB_SESSIONS_FILE: path.join(
      process.platform === 'win32' ? path.join(dir, 'textgenhub') : path.join(dir, '.local', 'share', 'textgenhub'),
      'sessions.json') } });
    assert.equal(interrupted.status, 0, interrupted.stderr);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') break; throw error; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
    const data = read();
    data.generating = false;
    data.chats[first.conversationId][1].finished = true;
    write(data);
    assert.equal(completed(handle, 'r1').state, 'completed');
    assert.equal(read().submissions, 1);
    assert.notEqual(run(submit(handle, 'r1'), 'hello').status, 0);
  });
});
