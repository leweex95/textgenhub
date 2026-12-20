const assert = require('node:assert/strict');

describe('Persistent browser diagnostics', function () {
  it('preserves the innermost operation without leaking exception messages', async function () {
    const { runBrowserOperation, safeOperationDiagnostic } = await import('../src/textgenhub/webui/chatgpt/lib/browser-operation.js');
    const secret = 'private prompt or URL';
    let caught;
    try {
      await runBrowserOperation('composer_preparation', () =>
        runBrowserOperation('submission', () => { throw Error(secret); }));
    } catch (error) { caught = error; }
    assert.deepEqual(safeOperationDiagnostic(caught), {
      operation: 'submission', errorKind: 'Error', reason: 'unspecified'
    });
    assert.ok(!JSON.stringify(safeOperationDiagnostic(caught)).includes(secret));
    assert.equal(safeOperationDiagnostic({ operation: secret, name: secret }).operation, 'unknown');
  });

  it('uses the same scoped composer for preparation and verification', async function () {
    const { composerSelectors, readComposerText } = await import('../src/textgenhub/webui/chatgpt/lib/composer.js');
    const selector = '.ProseMirror[contenteditable="true"]';
    assert.ok(composerSelectors.includes(selector));
    global.document = { querySelector: s => s === selector
      ? { innerText: 'test prompt', offsetParent: {}, getAttribute: () => null } : null };
    try { assert.equal(readComposerText(composerSelectors), 'test prompt'); }
    finally { delete global.document; }
  });

  it('persists uncertainty only after finding Send and before clicking once', async function () {
    const { clickPersistentSubmit } = await import('../src/textgenhub/webui/chatgpt/lib/persistent-submit.js');
    const events = [];
    await assert.rejects(() => clickPersistentSubmit({
      waitForSelector: async selector => {
        assert.match(selector, /aria-label="Send"/);
        events.push('found');
        return { evaluate: async () => { events.push('click'); throw Error('lost'); } };
      }
    }, async () => { events.push('journal'); }), /lost/);
    assert.deepEqual(events, ['found', 'journal', 'click']);
    let journaled = false;
    await assert.rejects(() => clickPersistentSubmit({
      waitForSelector: async () => { throw Error('timeout'); }
    }, async () => { journaled = true; }), /timeout/);
    assert.equal(journaled, false);
  });
});
