import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireAttemptLock } from '../src/textgenhub/webui/chatgpt/lib/attempt-lock.js';
function withPath(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'attempt-lock-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return path.join(dir,'session.lock');}
test('content-free phases are durable; successful response and cleanup release lock',t=>{
 const p=withPath(t),lock=acquireAttemptLock(p);
 assert.throws(()=>acquireAttemptLock(p),/busy/);
 lock.mark('submission_uncertain');lock.mark('response_observed');lock.mark('deletion_uncertain');lock.mark('finished');
 const rows=fs.readFileSync(p,'utf8').trim().split('\n').map(JSON.parse);
 assert.deepEqual(rows.map(r=>r.phase),['acquired','submission_uncertain','response_observed','deletion_uncertain','finished']);
 assert.equal(new Set(rows.map(r=>r.owner)).size,1);assert.equal(lock.releaseIfSafe(),true);assert.equal(fs.existsSync(p),false);
});
test('uncertain submission and cleanup retain lock, never permit replay',t=>{
 for(const phase of ['submission_uncertain','deletion_uncertain']){
  const p=withPath(t),lock=acquireAttemptLock(p);lock.mark(phase);
  assert.equal(lock.releaseIfSafe(),false);assert.equal(fs.existsSync(p),true);assert.throws(()=>acquireAttemptLock(p),/busy/);
 }
});
test('pre-submission exit releases only owned lock; legacy lock fails closed',t=>{
 const p=withPath(t),lock=acquireAttemptLock(p);assert.equal(lock.releaseIfSafe(),true);fs.writeFileSync(p,'');assert.throws(()=>acquireAttemptLock(p),/busy/);assert.equal(fs.existsSync(p),true);
});
