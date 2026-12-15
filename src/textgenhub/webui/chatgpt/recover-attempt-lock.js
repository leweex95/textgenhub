#!/usr/bin/env node
import path from 'node:path';
import { inspectAttemptLock, reconcileAttemptLock, abandonLegacyEmptyLock, abandonUncertainJournal, recoveryDenialReason } from './lib/attempt-lock.js';

// No session config, browser navigation, credentials or conversation content.
const args=process.argv.slice(2);
const port=args[0];
const recover=args[1]==='--reconcile-proven';
const abandonJournal=args[1]==='--abandon-uncertain-journal-after-local-quiescence' && /^[0-9]{1,20}$/.test(args[2]??'') && /^[a-f0-9]{64}$/.test(args[3]??'');
const abandon=args[1]==='--abandon-empty-legacy-after-local-quiescence' && /^[0-9]{1,20}$/.test(args[2]??'');
if (!/^\d{1,5}$/.test(port??'') || Number(port)<1 || Number(port)>65535 ||
    (args.length!==1 && !(args.length===2&&recover) && !(args.length===3&&abandon) && !(args.length===4&&abandonJournal))) {
  console.error('Usage: node recover-attempt-lock.js PORT [--reconcile-proven | --abandon-empty-legacy-after-local-quiescence PRIOR_RUN_ID | --abandon-uncertain-journal-after-local-quiescence PRIOR_RUN_ID JOURNAL_SHA256]');
  process.exit(2);
}
const base=process.platform==='win32'?process.env.LOCALAPPDATA:process.env.HOME;
if (!base) {console.error('Session directory unavailable');process.exit(2);}
const dir=process.platform==='win32'?path.join(base,'textgenhub'):path.join(base,'.local','share','textgenhub');
const lock=path.join(dir,'sessions.json.'+Number(port)+'.lock');
try {
  const result=abandonJournal?await abandonUncertainJournal(lock,Number(port),{confirmedQuiescent:true,priorRunId:args[2],journalSha256:args[3]}):abandon?await abandonLegacyEmptyLock(lock,Number(port),{confirmedQuiescent:true,priorRunId:args[2]}):recover?reconcileAttemptLock(lock):inspectAttemptLock(lock);
  console.log(JSON.stringify(result));
  if (result.state!=='absent'&&result.state!=='reconciled'&&result.state!=='legacy_abandoned'&&result.state!=='journal_abandoned'&&!result.recovery_permitted)process.exitCode=1;
} catch (error) {
  console.error(JSON.stringify({state:'recovery_denied_or_unavailable',reason:recoveryDenialReason(error),replay_permitted:false}));
  process.exitCode=1;
}
