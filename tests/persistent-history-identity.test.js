import assert from 'node:assert/strict';
import { digest, historyEvidence, historyBaseline, anchoredSnapshot, baselineForRequest, baselineEnd, inspectTurns } from '../src/textgenhub/webui/chatgpt/lib/request-lifecycle.js';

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
  it('handles virtualized older turns while verifying the latest exact journal pair', () => {
    const older = [{ role: 'user', text: 'Older' }, { role: 'assistant', text: 'Answer' }];
    const initial = { turns: [...older, ...original.turns] };
    const selected = anchoredSnapshot(initial, evidence);
    const request = { anchoredHistory: true, baselineEvidence: evidence,
      baseline: historyBaseline(selected, evidence), promptHash: digest('new request') };
    const current = { turns: [...rendered.turns, { role: 'user', text: 'new request' },
      { role: 'assistant', text: 'new answer' }], generating: true };
    assert.deepEqual(baselineForRequest(request, current).slice(0, 2), request.baseline);
    assert.equal(inspectTurns(request, current).state, 'generating');
    assert.equal(anchoredSnapshot({ turns: [...original.turns, ...original.turns] }, evidence), null);
    current.turns[1].text = 'Changed answer';
    assert.equal(inspectTurns(request, current).reason, 'history_changed');
  });
  it('tolerates historical progress containers hydrating after the baseline', () => {
    const journal = historyEvidence([completed]);
    const initial = anchoredSnapshot(original, journal);
    const request = { anchoredHistory: true, baselineEvidence: journal,
      baseline: historyBaseline(initial, journal), promptHash: digest('new request') };
    const hydrated = { turns: [original.turns[0],
      { role: 'assistant', text: '', intermediate: true, identity: 'progress' }, original.turns[1]] };
    assert.deepEqual(baselineForRequest(request, hydrated), request.baseline);
    assert.equal(baselineEnd(request, hydrated.turns), 3);
    hydrated.turns.push({ role: 'user', text: 'new request' },
      { role: 'assistant', text: 'new answer', finished: true });
    assert.equal(inspectTurns(request, hydrated, 1000, 0).state, 'completed');
  });
  it('anchors through agent progress and code-editor hydration while protecting prose and footer', () => {
    const footer = '```orchestrator-response-v1\n{"state":"ready"}\n```';
    const prose = 'Verified scheduler analysis with a detailed explanation of recovery. '.repeat(5);
    const saved = prose + '\n```python\nprint(1)\n```\n' + footer;
    const renderedCode = saved.replace('print(1)', 'print(2)');
    const journal = historyEvidence([{ state: 'completed', promptHash: digest('request'), response: saved }]);
    const current = { turns: [{ role: 'user', text: 'request' },
      { role: 'assistant', text: '', intermediate: true },
      { role: 'assistant', text: renderedCode, finished: true }] };
    assert.ok(anchoredSnapshot(current, journal));
    current.turns[2].text = renderedCode.replace('ready', 'changed');
    assert.equal(anchoredSnapshot(current, journal), null);
    current.turns[2].text = renderedCode.replace('Verified scheduler', 'Changed scheduler');
    assert.equal(anchoredSnapshot(current, journal), null);
  });
});
