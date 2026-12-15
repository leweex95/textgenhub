#!/usr/bin/env node
import path from 'node:path';
import { inspectAttemptLock, reconcileAttemptLock } from './lib/attempt-lock.js';

// No session config, browser navigation, credentials or conversation content.
const args=process.argv.slice(2);
const port=args[0];
const recover=args[1]==='--reconcile-proven';
if (!/^\d{1,5}$/.test(port??'') || Number(port)<1 || Number(port)>65535 ||
    (args.length!==1 && !(args.length===2&&recover))) {
  console.error('Usage: node recover-attempt-lock.js PORT [--reconcile-proven]');
  process.exit(2);
}
const base=process.platform==='win32'?process.env.LOCALAPPDATA:process.env.HOME;
if (!base) {console.error('Session directory unavailable');process.exit(2);}
const dir=process.platform==='win32'?path.join(base,'textgenhub'):path.join(base,'.local','share','textgenhub');
const lock=path.join(dir,'sessions.json.'+Number(port)+'.lock');
try {
  const result=recover?reconcileAttemptLock(lock):inspectAttemptLock(lock);
  console.log(JSON.stringify(result));
  if (result.state!=='absent'&&result.state!=='reconciled'&&!result.recovery_permitted)process.exitCode=1;
} catch {
  console.error(JSON.stringify({state:'recovery_denied_or_unavailable',replay_permitted:false}));
  process.exitCode=1;
}
