import assert from 'node:assert/strict';
import { replaceComposerText } from '../src/textgenhub/webui/chatgpt/lib/composer.js';

describe('persistent composer replacement', () => {
  function pageWith(events, failure) {
    return {
      async focus(selector) { events.push(['focus', selector]); },
      keyboard: {
        async down(key) { events.push(['down', key]); },
        async up(key) { events.push(['up', key]); },
        async press(key) { events.push(['press', key]); if (key === failure) throw Error('input failed'); },
        async sendCharacter(text) { events.push(['text', text]); }
      },
      async waitForFunction(fn, options, selector) {
        events.push(['empty', selector]);
        if (failure === 'empty') throw Error('editor did not clear');
      }
    };
  }
  it('clears through keyboard events and waits before inserting the new prompt', async () => {
    const events = [];
    await replaceComposerText(pageWith(events), '#editor', 'new prompt');
    assert.deepEqual(events, [['focus','#editor'], ['down','Control'], ['press','A'], ['up','Control'],
      ['press','Backspace'], ['empty','#editor'], ['text','new prompt']]);
  });
  it('never inserts when clearing cannot be verified', async () => {
    const events = [];
    await assert.rejects(replaceComposerText(pageWith(events, 'empty'), '#editor', 'new prompt'));
    assert.equal(events.some(([kind]) => kind === 'text'), false);
  });
  it('releases the modifier even when selection fails', async () => {
    const events = [];
    await assert.rejects(replaceComposerText(pageWith(events, 'A'), '#editor', 'new prompt'));
    assert.deepEqual(events.at(-1), ['up','Control']);
  });
});
