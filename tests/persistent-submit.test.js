const assert = require('node:assert/strict');

describe('Persistent submit control', function () {
  it('clicks the enabled send control once and propagates errors', async function () {
    const { clickPersistentSubmit } = await import('../src/textgenhub/webui/chatgpt/lib/persistent-submit.js');
    let clicks = 0;
    const page = { waitForSelector: async () => ({ evaluate: async () => { clicks++; return true; } }) };
    await clickPersistentSubmit(page);
    assert.equal(clicks, 1);
    await assert.rejects(() => clickPersistentSubmit({
      waitForSelector: async () => ({ evaluate: async () => { clicks++; throw Error('lost acknowledgement'); } })
    }), /lost acknowledgement/);
    assert.equal(clicks, 2);
  });
});
