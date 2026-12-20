import assert from 'node:assert/strict';
import { composerSelectors, readComposerText } from '../src/textgenhub/webui/chatgpt/lib/composer.js';
describe('ChatGPT composer selection', () => {
  it('does not select editable code blocks in historical responses', () => {
    const code = { innerText: 'code editor', offsetParent: {}, getAttribute: () => null };
    const composer = { innerText: 'actual prompt', offsetParent: {}, getAttribute: () => null };
    const previous = globalThis.document;
    try {
      globalThis.document = { querySelector: selector =>
        selector === '.ProseMirror[contenteditable="true"]' ? composer :
        selector === '[contenteditable="true"][role="textbox"]' ? code : null };
      assert.equal(readComposerText(composerSelectors), 'actual prompt');
      assert.ok(!composerSelectors.includes('[contenteditable="true"][role="textbox"]'));
    } finally { globalThis.document = previous; }
  });
});
