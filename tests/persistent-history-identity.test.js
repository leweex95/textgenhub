import assert from 'node:assert/strict';
import { digest, historyEvidence, historyBaseline, baselineForRequest, inspectTurns } from '../src/textgenhub/webui/chatgpt/lib/request-lifecycle.js';

describe('journaled transcript identity', () => {
  const prompt = 'Read https://example.com/a';
  const completed = { state: 'completed', promptHash: digest(prompt),
    response: 'Completed answer' };
  const evidence = historyEvidence([completed]);
  const original = { turns: [{ role: 'user', text: prompt },
    { role: 'assistant', text: completed.response }] };
  const rendered = { turns: [{ role: 'user', text: 'Read [https://example.com/a](https://example.com/a) Show more' },
    { role: 'assistant', text: 'Completed  answer' }] };
  it('recognizes journaled turns across known rendering differences', () => {
    assert.deepEqual(historyBaseline(original, evidence), historyBaseline(rendered, evidence));
  });
  it('rejects altered historical answers and prompts', () => {
    const request = { baselineEvidence: evidence, baseline: historyBaseline(original, evidence),
      promptHash: digest('new request') };
    const altered = structuredClone(rendered);
    altered.turns[1].text = 'Changed answer';
    assert.notDeepEqual(baselineForRequest(request, altered), request.baseline);
    assert.equal(inspectTurns(request, altered).reason, 'history_changed');
    altered.turns[1].text = completed.response;
    altered.turns[0].text = 'Read https://example.com/b';
    assert.notDeepEqual(baselineForRequest(request, altered), request.baseline);
  });
  it('keeps legacy raw baselines and ignores uncompleted journal entries', () => {
    assert.deepEqual(historyEvidence([{ ...completed, state: 'submitted' }]), []);
    assert.notDeepEqual(baselineForRequest({}, original), baselineForRequest({}, rendered));
  });
  it('reconciles journaled rendering across a virtualized history suffix', () => {
    const second = { state: 'completed', promptHash: digest('second'), response: 'second answer' };
    const journal = historyEvidence([completed, second]);
    const baseline = historyBaseline({ turns: [...original.turns,
      { role: 'user', text: 'second' }, { role: 'assistant', text: 'second answer', identity: 'a2' }] }, journal);
    const request = { baseline, baselineEvidence: journal, promptHash: digest('new request') };
    const visible = { generating: false, turns: [
      { role: 'user', text: 'second' }, { role: 'assistant', text: 'second answer', identity: 'a2' },
      { role: 'user', text: 'new request' }, { role: 'assistant', text: 'new answer', finished: true }] };
    assert.equal(inspectTurns(request, visible, 1000, 0).state, 'completed');
    visible.turns[1].text = 'changed answer';
    assert.equal(inspectTurns(request, visible, 1000, 0).reason, 'history_changed');
  });
});
