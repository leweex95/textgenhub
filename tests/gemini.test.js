import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { selectSession, askGemini } from '../src/textgenhub/webui/gemini/gemini_cli.js';
import { geminiId, geminiHome } from '../src/textgenhub/webui/gemini/conversation-dom.js';

describe('Gemini shared sessions', () => {
  const data = {
    sessions: [
      { index: 0, debugPort: 9222, userDataDir: 'profile-a' },
      { index: 3, debugPort: 9223, userDataDir: 'profile-b', provider: 'chatgpt' }
    ],
    default_session: 0,
    metadata: { last_active_session_index: 3 }
  };
  it('uses the same registry and honors explicit and default indexes', () => {
    assert.equal(selectSession(data).index, 3);
    assert.equal(selectSession(data, 0).index, 0);
    assert.throws(() => selectSession(data, 9));
    assert.throws(() => selectSession({ sessions: [{ index: 0, debugPort: 0 }] }));
  });
  it('rejects invalid input before opening a browser', async () => {
    await assert.rejects(askGemini('  '), /prompt/i);
    await assert.rejects(askGemini('hello', { session: -1 }), /session/);
    await assert.rejects(askGemini('hello', { timeout: 0 }), /timeout/);
  });
  it('validates conversation URLs and account-specific paths', () => {
    const id = '0123456789abcdef';
    assert.equal(geminiId('https://gemini.google.com/u/2/app/' + id), id);
    assert.equal(geminiId('https://gemini.google.com.attacker.invalid/app/' + id), null);
    assert.equal(geminiId('https://user@gemini.google.com/app/' + id), null);
    assert.equal(geminiHome('https://gemini.google.com/u/2/app?hl=hu'), true);
    assert.equal(geminiHome('https://gemini.google.com/app/' + id), false);
  });
  it('refuses foreign or pending scopes without contacting a browser', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-scope-'));
    const scope = path.join(dir, 'scope.json');
    const cli = path.resolve('src/textgenhub/webui/gemini/gemini_cli.js');
    const run = () => spawnSync(process.execPath, [cli, '--prompt-stdin', '--raw'], {
      input: 'hello', encoding: 'utf8',
      env: { ...process.env, TEXTGENHUB_CONVERSATION_SCOPE_FILE: scope }
    });
    try {
      fs.writeFileSync(scope, JSON.stringify({ provider: 'chatgpt', handle: 'h', sessionIndex: 0 }));
      assert.notEqual(run().status, 0);
      fs.writeFileSync(scope, JSON.stringify({ provider: 'gemini', handle: 'h', sessionIndex: 0, pendingRequestId: 'r' }));
      const result = run();
      assert.notEqual(result.status, 0);
      assert.equal(JSON.parse(result.stderr).requestId, 'r');
      assert.equal(fs.existsSync(scope + '.lock'), false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('recovers a completed scoped request from the durable registry', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgh-scope-recovery-'));
    const scope = path.join(dir, 'scope.json');
    const registry = path.join(dir, 'registry.json');
    try {
      fs.writeFileSync(scope, JSON.stringify({ provider: 'gemini', handle: 'h', sessionIndex: 0, pendingRequestId: 'r' }));
      fs.writeFileSync(registry, JSON.stringify({ conversations: { h: {
        handle: 'h', session: 0, conversationId: '0123456789abcdef',
        requests: { r: { state: 'completed', completionEvidence: 'terminal_turn', response: 'READY' } }
      } } }));
      const result = spawnSync(process.execPath, [
        path.resolve('src/textgenhub/webui/gemini/gemini_cli.js'), '--recover-scope'
      ], { encoding: 'utf8', env: { ...process.env, TEXTGENHUB_CONVERSATION_SCOPE_FILE: scope,
        TEXTGENHUB_GEMINI_CONVERSATIONS: registry } });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).response, 'READY');
      assert.equal(JSON.parse(fs.readFileSync(scope)).pendingRequestId, undefined);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
