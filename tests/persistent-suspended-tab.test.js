import assert from 'node:assert/strict';
import { recoverSuspendedNavigation } from '../src/textgenhub/webui/chatgpt/lib/managed-page.js';
describe('suspended verification tab', () => {
  it('reloads the addressed page after a transient navigation failure', async () => {
    const calls = [];
    assert.equal(await recoverSuspendedNavigation(async force => {
      calls.push(force); if (!force) throw Error('renderer unavailable'); return 'verified';
    }), 'verified');
    assert.deepEqual(calls, [false, true]);
  });
  it('does not retry identity or authentication errors', async () => {
    const failure = Object.assign(Error('identity'), { state: 'conversation_unavailable' });
    let calls = 0;
    await assert.rejects(recoverSuspendedNavigation(async () => { calls++; throw failure; }), e => e === failure);
    assert.equal(calls, 1);
  });
});
