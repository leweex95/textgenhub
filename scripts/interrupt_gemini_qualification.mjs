// Qualification only. Terminate exactly the synthetic test's acknowledged
// worker after checking its durable request and browser-lock ownership.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sessionsPath, selectSession } from '../src/textgenhub/webui/gemini/sessions.js';
const [handle, id] = process.argv.slice(2);
const sessionFile = sessionsPath();
const registryFile = process.env.TEXTGENHUB_GEMINI_CONVERSATIONS ||
  path.join(path.dirname(sessionFile), 'gemini-conversations.json');
const item = JSON.parse(fs.readFileSync(registryFile, 'utf8')).conversations[handle];
const request = item?.requests?.[id];
if (!request || !['submitted', 'generating'].includes(request.state) ||
    !Number.isSafeInteger(request.workerPid) || request.workerPid <= 0 || !request.lockOwner)
  throw new Error('Synthetic worker is no longer interruptible');
const session = selectSession(JSON.parse(fs.readFileSync(sessionFile, 'utf8')), item.session);
const journal = fs.readFileSync(sessionFile + '.' + session.debugPort + '.lock', 'utf8');
const last = JSON.parse(journal.trim().split('\n').at(-1));
if (last.owner !== request.lockOwner || last.pid !== request.workerPid || last.phase !== 'submission_uncertain')
  throw new Error('Worker ownership could not be verified');
const command = process.platform === 'win32'
  ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${request.workerPid}').CommandLine`], { encoding: 'utf8' })
  : fs.readFileSync('/proc/' + request.workerPid + '/cmdline', 'utf8');
if (!command.includes('conversation_cli.js') || !command.includes(handle) || !command.includes(id))
  throw new Error('Process identity could not be verified');
process.kill(request.workerPid, 'SIGTERM');
console.log('Synthetic worker interrupted');
