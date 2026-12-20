const assert = require('node:assert/strict');

describe('Rendered persistent prompts', function () {
  let lifecycle;
  before(async function () {
    lifecycle = await import('../src/textgenhub/webui/chatgpt/lib/request-lifecycle.js');
  });

  it('reconciles an exact rendered link and trailing composer artifact', function () {
    const prompt = 'Review https://example.com/a and report';
    const item = { conversationId: 'conversation', requests: {} };
    const req = lifecycle.prepareRequest(item, 'request', prompt, []);
    const snapshot = { turns: [
      { role: 'user', text: 'Review [https://example.com/a](https://example.com/a) and report ' + String.fromCharCode(92) },
      { role: 'assistant', text: 'Done', finished: true }
    ] };
    assert.equal(lifecycle.inspectTurns(req, snapshot, 100, 0).state, 'completed');
    assert.equal(lifecycle.inspectTurns(req, snapshot, 101, 0).state, 'completed');
  });

  it('rejects altered links, duplicate turns and changed history', function () {
    const item = { conversationId: 'conversation', requests: {} };
    const req = lifecycle.prepareRequest(item, 'request', 'Visit https://example.com/a', []);
    const user = { role: 'user', text: 'Visit [https://example.com/a](https://evil.example/a)' };
    assert.equal(lifecycle.inspectTurns(req, { turns: [user] }).state, 'submission_outcome_uncertain');
    const exact = { role: 'user', text: 'Visit https://example.com/a' };
    assert.equal(lifecycle.inspectTurns(req, { turns: [exact, exact] }).reason, 'duplicate_user_turn');
    req.baseline = [lifecycle.digest('user:previous')];
    assert.equal(lifecycle.inspectTurns(req, { turns: [exact] }).reason, 'history_changed');
  });

  it('verifies a long bubble with the trailing Show more control only by digest', function () {
    const item = { conversationId: 'conversation', requests: {} };
    const req = lifecycle.prepareRequest(item, 'request', 'Long prompt', []);
    const observed = 'Long prompt\n' + String.fromCharCode(92) + '\n\nShow more';
    assert.equal(lifecycle.matchesObservedPrompt(req, observed), true);
    assert.equal(lifecycle.matchesObservedPrompt(req, 'Long prompt\n\nShow more'), true);
    assert.equal(lifecycle.matchesObservedPrompt(req, observed.replace('Long', 'Other')), false);
  });

  it('recovers delayed turns without resubmitting', function () {
    const item = { conversationId: 'conversation', requests: {} };
    const req = lifecycle.prepareRequest(item, 'request', 'Hello', []);
    lifecycle.transition(req, 'submission_outcome_uncertain');
    assert.equal(lifecycle.inspectTurns(req, { turns: [] }).state, 'submission_outcome_uncertain');
    const observation = lifecycle.inspectTurns(req, { turns: [{ role: 'user', text: 'Hello' }] });
    lifecycle.applyObservation(req, observation);
    assert.equal(req.state, 'generating');
    assert.throws(() => lifecycle.prepareRequest(item, 'request', 'Hello', []), /replay/);
  });
});
