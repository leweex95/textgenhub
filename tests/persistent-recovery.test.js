const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

describe('Persistent request recovery', function () {
  let life, lock;
  const cli = path.resolve('src/textgenhub/webui/chatgpt/conversation_cli.js');
  const user = text => ({ role: 'user', text });
  const assistant = text => ({ role: 'assistant', text, finished: true });
  const snap = (turns, generating = false, problem = null) => ({ turns, generating, problem });
  before(async () => {
    life = await import('../src/textgenhub/webui/chatgpt/lib/request-lifecycle.js');
    lock = await import('../src/textgenhub/webui/chatgpt/lib/attempt-lock.js');
  });
  function fixture() {
    const item = { conversationId: '01234567-89ab-cdef-0123-456789abcdef', requests: {} };
    const baseline = [user('old'), assistant('old answer')];
    const request = life.prepareRequest(item, 'r1', 'new prompt', life.turnBaseline(snap(baseline)), 0);
    life.transition(request, 'submission_outcome_uncertain', 1);
    return { item, request, baseline, turns: [...baseline, user('new prompt')] };
  }
  it('requires an exact prior history, one matching user turn and assistant evidence before acknowledging', () => {
    const { request, baseline, turns } = fixture();
    assert.equal(life.baselineMatches(request, baseline.slice(0, 1)), false);
    assert.equal(life.submissionObserved(request, snap(turns)), false);
    assert.equal(life.requestHydrated(request, turns), false);
    assert.equal(life.requestHydrated(request, [...turns, { role: 'assistant', text: '' }]), false);
    assert.equal(life.requestHydrated(request, [...turns, assistant('answer')]), true);
    assert.equal(life.submissionObserved(request, snap([...turns, assistant('answer')])), true);
    assert.equal(life.submissionObserved(request, snap([...turns, assistant('answer'), user('new prompt')])), false);
    assert.equal(life.submissionObserved(request, snap([user('changed'), ...turns.slice(1), assistant('answer')])), false);
  });
  it('keeps prior assistant identity stable when rich Markdown hydrates', () => {
    const before = snap([user('question'), { ...assistant('plain'), identity: 'turn-1' }]);
    const request = { baseline: life.turnBaseline(before) };
    assert.equal(life.baselineMatches(request, [user('question'), { ...assistant('**plain**'), identity: 'turn-1' }]), true);
    assert.equal(life.baselineMatches(request, [user('question'), { ...assistant('plain'), identity: 'turn-2' }]), false);
  });
  it('reconciles a virtualized history only with a unique matching user and assistant suffix', () => {
    const old = [user('first'), { ...assistant('a'), identity: 'a' }, user('second'),
      { ...assistant('b'), identity: 'b' }];
    const request = life.prepareRequest({ requests: {} }, 'r', 'new', life.turnBaseline(snap(old)));
    const visible = [...old.slice(2), user('new'), assistant('answer')];
    assert.equal(life.baselineEnd(request, visible), 2);
    assert.equal(life.inspectTurns(request, snap(visible), 100, 0).state, 'completed');
    assert.equal(life.baselineEnd(request, [user('wrong'), ...visible.slice(1)]), -1);
    assert.equal(life.inspectTurns(request, snap([visible[0], visible[1], ...visible])).state,
      'submission_outcome_uncertain');
  });
  it('monitors arbitrarily long generation, flags stalls, and waits for stable completion', () => {
    const { request, turns } = fixture();
    let observation = life.inspectTurns(request, snap([...turns, assistant('partial')], true), 1000, 10000, 30000);
    life.applyObservation(request, observation, 1000);
    assert.equal(request.state, 'generating');
    observation = life.inspectTurns(request, snap([...turns, assistant('partial')], true), 3600000, 10000, 30000);
    assert.equal(observation.stalled, true);
    assert.equal(observation.state, 'generating');
    assert.equal(life.inspectTurns(request, snap([...turns, assistant('final')]), 3601000).state, 'generating');
    observation = life.inspectTurns(request, snap([...turns, assistant('final')]), 3612000);
    life.applyObservation(request, observation, 3612000);
    assert.equal(request.response, 'final');
    assert.equal(request.state, 'completed');
  });
  it('recovers interrupted submission only from the matching exact turn and history', () => {
    const { item, request, turns } = fixture();
    assert.equal(life.inspectTurns(request, snap(turns.slice(0, -1))).state, 'submission_outcome_uncertain');
    assert.equal(life.inspectTurns(request, snap([...turns.slice(0, -1), user('different')])).state, 'submission_outcome_uncertain');
    assert.equal(life.inspectTurns(request, snap([user('changed'), ...turns.slice(1)])).reason, 'history_changed');
    assert.throws(() => life.prepareRequest(item, 'r1', 'new prompt', []), /replay/);
    assert.throws(() => life.prepareRequest(item, 'r2', 'other', []), /outstanding/);
    const observation = life.inspectTurns(request, snap([...turns, assistant('answer')]), 100, 0);
    life.applyObservation(request, observation, 100);
    assert.equal(request.state, 'completed');
  });
  it('never completes stable partial, interrupted or empty final turns', () => {
    const { request, turns } = fixture();
    const partial = { role: 'assistant', text: 'partial', finished: false };
    life.inspectTurns(request, snap([...turns, partial]), 100, 10);
    assert.equal(life.inspectTurns(request, snap([...turns, partial]), 1000, 10).reason, 'completion_unverified');
    const final = assistant('finished');
    assert.equal(life.inspectTurns(request, snap([...turns, final], true), 2000, 0).state, 'generating');
    assert.equal(life.inspectTurns(request, snap([...turns, final, { role: 'assistant', text: '', finished: false }]), 3000, 0).state,
      'submission_outcome_uncertain');
    assert.notEqual(request.state, 'completed');
  });
  it('matches rendered fenced prompts and ignores explicitly identified agent progress', () => {
    const prompt = 'Review this\n```json\n{"x":1}\n```';
    const item = { requests: {} };
    const req = life.prepareRequest(item, 'r', prompt, []);
    life.transition(req, 'submission_outcome_uncertain');
    const observation = life.inspectTurns(req, snap([
      user('Review this {"x":1}'), { role: 'assistant', text: '', intermediate: true, finished: false }, assistant('done')
    ]), 1, 0);
    assert.equal(observation.state, 'completed');
    assert.equal(observation.response, 'done');
  });
  it('keeps an agent pause generating even without a stop control', () => {
    const { request, turns } = fixture();
    const progress = snap([...turns, { role: 'assistant', text: '', intermediate: true, finished: false }]);
    life.inspectTurns(request, progress, 100, 10, 20);
    const observation = life.inspectTurns(request, progress, 100000, 10, 20);
    assert.equal(observation.state, 'generating');
    assert.equal(observation.stalled, true);
  });
  it('classifies outages, authentication, limits, context, unavailable chats and malformed DOM', () => {
    const { request, turns } = fixture();
    assert.equal(life.classifyProblem({ name: 'LoginRequiredError' }), 'authentication_required');
    assert.equal(life.classifyProblem({ name: 'TargetCloseError' }), 'service_unavailable');
    assert.equal(life.inspectTurns(request, null).state, 'service_unavailable');
    assert.equal(life.inspectTurns(request, snap([null])).reason, 'malformed_dom');
    for (const problem of ['usage_limit_reached', 'context_exhausted', 'conversation_unavailable', 'service_unavailable'])
      assert.equal(life.inspectTurns(request, snap(turns, false, problem)).state, problem);
    assert.equal(life.inspectTurns(request, snap(turns, false, 'failed')).state, 'failed');
    assert.equal(life.inspectTurns(request, snap([], false, 'failed')).state, 'submission_outcome_uncertain');
    let breaker;
    for (let i = 0; i < 3; i++) breaker = life.recordOutage(breaker, 10000);
    assert.equal(life.retryDelay(breaker, 10000), 30000);
    assert.equal(life.retryDelay(breaker, 40000), 0);
  });
  it('resumes observation after a browser restart without resubmitting', () => {
    const { request, turns } = fixture();
    life.applyObservation(request, life.inspectTurns(request, snap([...turns, assistant('partial')], true), 100), 100);
    const restored = JSON.parse(JSON.stringify(request));
    life.applyObservation(restored, { state: 'service_unavailable' }, 200);
    const resumed = life.inspectTurns(restored, snap([...turns, assistant('finished')]), 100000);
    assert.equal(resumed.state, 'generating');
    life.applyObservation(restored, life.inspectTurns(restored, snap([...turns, assistant('finished')]), 111000), 111000);
    assert.equal(restored.response, 'finished');
    assert.equal(restored.history.filter(event => event.state === 'submitted').length, 1);
  });
  it('persists completed responses and retrieves them in a separate process without a browser', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-restart-'));
    try {
      const file = path.join(dir, 'registry.json');
      const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
        encoding: 'utf8', env: { ...process.env, TEXTGENHUB_CONVERSATIONS: file }
      });
      const attached = run('attach', '--id', '01234567-89ab-cdef-0123-456789abcdef');
      assert.equal(attached.status, 0, attached.stderr);
      const handle = JSON.parse(attached.stdout.trim().split('\n').at(-1)).handle;
      const registry = JSON.parse(fs.readFileSync(file, 'utf8'));
      const item = registry.conversations[handle];
      const req = life.prepareRequest(item, 'r', 'prompt', []);
      life.transition(req, 'submission_outcome_uncertain');
      life.applyObservation(req, life.inspectTurns(req, snap([user('prompt'), assistant('saved')]), 1, 0), 1);
      fs.writeFileSync(file, JSON.stringify(registry));
      const retrieved = run('retrieve', '--handle', handle, '--request-id', 'r');
      assert.equal(retrieved.status, 0, retrieved.stderr);
      assert.equal(JSON.parse(retrieved.stdout.trim().split('\n').at(-1)).response, 'saved');
      const status = run('status', '--handle', handle, '--request-id', 'r');
      assert.equal(JSON.parse(status.stdout.trim().split('\n').at(-1)).state, 'completed');
      const replay = run('submit', '--handle', handle, '--request-id', 'r');
      assert.notEqual(replay.status, 0);
      assert.match(replay.stderr, /refusing replay/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('recovers only an exact dead persistent lock owner after a simulated process crash', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-crash-'));
    try {
      const file = path.join(dir, 'browser.lock');
      const modulePath = path.resolve('src/textgenhub/webui/chatgpt/lib/attempt-lock.js');
      const child = spawnSync(process.execPath, ['--input-type=module', '-e',
        "import {acquireAttemptLock} from " + JSON.stringify(require('node:url').pathToFileURL(modulePath).href) +
        "; const l=acquireAttemptLock(" + JSON.stringify(file) + "); l.mark('submission_uncertain'); console.log(l.owner); process.exit(73);"
      ], { encoding: 'utf8' });
      assert.equal(child.status, 73, child.stderr);
      assert.throws(() => lock.reconcilePersistentLock(file, 'wrong-owner'));
      assert.equal(fs.existsSync(file), true);
      lock.reconcilePersistentLock(file, child.stdout.trim());
      assert.equal(fs.existsSync(file), false);
      assert.equal(fs.readdirSync(dir).filter(n => n.includes('.persistent.')).length, 1);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
