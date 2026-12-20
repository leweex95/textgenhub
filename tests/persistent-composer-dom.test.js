import assert from 'node:assert/strict';
import { readComposerText } from '../src/textgenhub/webui/chatgpt/lib/composer.js';
import { digest, matchesObservedPrompt } from '../src/textgenhub/webui/chatgpt/lib/request-lifecycle.js';

describe('persistent composer DOM text', () => {
  it('ignores visual wrapping while preserving actual paragraph boundaries', () => {
    const text = value => ({ nodeType: 3, textContent: value });
    const element = (nodeName, ...childNodes) => ({ nodeType: 1, nodeName, childNodes });
    const editor = { ...element('DIV', element('P', text('long'), element('SPAN', text('word'))),
      element('P', text('next'), element('BR'), text('line'))),
      innerText: 'long word\nnext\nline', offsetParent: {}, getAttribute: () => null };
    global.document = { querySelector: () => editor };
    try {
      const observed = readComposerText(['editor']);
      assert.equal(observed, 'longword\nnext\nline\n');
      assert.ok(matchesObservedPrompt({ promptHash: digest('longword\nnext\nline') }, observed));
      assert.ok(!matchesObservedPrompt({ promptHash: digest('long word\nnext\nline') }, observed));
    } finally { delete global.document; }
  });
  it('reads native textarea values', () => {
    global.document = { querySelector: () => ({ value: 'draft', offsetParent: {}, getAttribute: () => null }) };
    try { assert.equal(readComposerText(['textarea']), 'draft'); }
    finally { delete global.document; }
  });
});
