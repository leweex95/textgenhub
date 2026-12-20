import assert from 'node:assert/strict';
import { stableSnapshot, snapshotWithBaseline } from '../src/textgenhub/webui/chatgpt/lib/snapshot-stability.js';
import { turnBaseline } from '../src/textgenhub/webui/chatgpt/lib/request-lifecycle.js';

describe('persistent transcript hydration', () => {
  function fixture(snapshots) {
    let time = 0, index = 0;
    return {
      read: async () => snapshots[Math.min(index++, snapshots.length - 1)],
      options: { now: () => time, sleep: async ms => { time += ms; },
        quietMs: 500, timeoutMs: 2000, intervalMs: 250 }
    };
  }
  const transcript = text => ({ turns: [
    { role: 'user', text: 'request' }, { role: 'assistant', text }
  ], generating: false, problem: null });
  it('waits for initially empty assistant text and subsequent hydration', async () => {
    const f = fixture([transcript(''), transcript('partial'), transcript('complete')]);
    assert.equal((await stableSnapshot(f.read, f.options)).turns[1].text, 'complete');
  });
  it('accepts identified agent progress only before a terminal answer', async () => {
    const progress = { role: 'assistant', text: '', intermediate: true, finished: false, identity: 'progress' };
    const complete = transcript('complete');
    complete.turns[1].finished = true;
    complete.turns.splice(1, 0, progress);
    const f = fixture([complete]);
    assert.deepEqual((await stableSnapshot(f.read, f.options)).turns, complete.turns);
    const g = fixture([{ ...complete, turns: complete.turns.slice(0, 2) }]);
    await assert.rejects(stableSnapshot(g.read, g.options), /transcript_not_stable/);
  });
  it('fails closed when transcript never stabilizes', async () => {
    const f = fixture([transcript('')]);
    await assert.rejects(stableSnapshot(f.read, f.options), /transcript_not_stable/);
  });
  it('allows an empty fresh conversation and returns active generation without waiting', async () => {
    const f = fixture([{ turns: [], generating: false, problem: null }]);
    assert.deepEqual((await stableSnapshot(f.read, { ...f.options, requireTurns: false })).turns, []);
    const active = { ...transcript('partial'), generating: true };
    const g = fixture([active]);
    assert.equal(await stableSnapshot(g.read, g.options), active);
  });
  it('waits for the exact saved baseline during retrieval', async () => {
    const f = fixture([transcript(''), transcript('complete')]);
    const baseline = turnBaseline(transcript('complete'));
    const result = await snapshotWithBaseline(f.read, baseline, f.options);
    assert.deepEqual(turnBaseline(result), baseline);
  });
  it('never accepts a changed baseline after the read deadline', async () => {
    const f = fixture([transcript('changed')]);
    const baseline = turnBaseline(transcript('original'));
    const result = await snapshotWithBaseline(f.read, baseline, f.options);
    assert.notDeepEqual(turnBaseline(result), baseline);
  });
});
