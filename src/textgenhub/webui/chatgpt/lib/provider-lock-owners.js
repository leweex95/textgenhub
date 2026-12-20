import fs from 'node:fs';
import path from 'node:path';

// Both providers share a browser lock. Only a durable request journal can
// authorize recovery of an interrupted submission owned by either provider.
export function registeredBrowserOwners(sessionFile) {
  const dir = path.dirname(sessionFile);
  const files = [process.env.TEXTGENHUB_CONVERSATIONS || path.join(dir, 'conversations.json'),
    process.env.TEXTGENHUB_GEMINI_CONVERSATIONS || path.join(dir, 'gemini-conversations.json')];
  return files.flatMap(file => {
    try {
      const registry = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Object.values(registry.conversations || {}).flatMap(c =>
        Object.values(c.requests || {}).map(q => q.lockOwner).filter(owner => typeof owner === 'string'));
    } catch { return []; }
  });
}
