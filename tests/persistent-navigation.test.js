import assert from 'node:assert/strict';
import { requiresConversationNavigation } from '../src/textgenhub/webui/chatgpt/lib/managed-page.js';
describe('persistent conversation navigation', () => {
  it('reloads even the addressed conversation before submitting', () => {
    assert.equal(requiresConversationNavigation('a', 'a', true), true);
    assert.equal(requiresConversationNavigation('a', 'a', false), false);
    assert.equal(requiresConversationNavigation('b', 'a', false), true);
    assert.equal(requiresConversationNavigation(null, 'a', true), true);
    assert.equal(requiresConversationNavigation(null, null, true), false);
  });
});
