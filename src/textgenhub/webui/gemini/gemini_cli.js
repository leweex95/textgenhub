#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import conversation from './conversation.cjs';
export { sessionsPath, selectSession } from './sessions.js';

export async function askGemini(prompt, options = {}) {
  return { response: await conversation.ask(prompt, options) };
}
async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--recover-scope')) {
    console.log(JSON.stringify(await conversation.recoverScope()));
    return;
  }
  if (args.includes('--html')) throw new Error('HTML output is unavailable for persistent Gemini responses');
  const value = flag => { const i = args.indexOf(flag); return i < 0 ? undefined : args[i + 1]; };
  let prompt = value('--prompt');
  if (args.includes('--prompt-stdin')) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    prompt = Buffer.concat(chunks).toString('utf8');
  }
  const session = value('--session');
  const result = await askGemini(prompt, {
    session: session === undefined ? undefined : Number(session),
    timeout: value('--timeout') === undefined ? 120 : Number(value('--timeout'))
  });
  console.log(args.includes('--raw') ? result.response : JSON.stringify(result));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ state: error.state || 'failed', error: error.message,
      handle: error.handle, requestId: error.requestId }));
    process.exitCode = 1;
  });
}
