const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {spawnSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
describe('Durable browser invocation lock', function () {
 let acquireAttemptLock, inspectAttemptLock, reconcileAttemptLock, abandonLegacyEmptyLock, abandonUncertainJournal, dirs;
 before(async function () { ({acquireAttemptLock,inspectAttemptLock,reconcileAttemptLock,abandonLegacyEmptyLock,abandonUncertainJournal}=await import('../src/textgenhub/webui/chatgpt/lib/attempt-lock.js')); });
 beforeEach(function () { dirs=[]; });
 afterEach(function () { for(const dir of dirs)fs.rmSync(dir,{recursive:true,force:true}); });
 function makePath(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'attempt-lock-'));dirs.push(dir);return path.join(dir,'session.lock');}
 it('persists phases and releases on successful cleanup',function(){
  const p=makePath(),lock=acquireAttemptLock(p);
  assert.throws(()=>acquireAttemptLock(p),/busy/);
  lock.mark('submission_uncertain');lock.mark('response_observed');lock.mark('deletion_uncertain');lock.mark('finished');
  const rows=fs.readFileSync(p,'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(r=>r.phase),['acquired','submission_uncertain','response_observed','deletion_uncertain','finished']);
  assert.equal(new Set(rows.map(r=>r.owner)).size,1);assert.equal(lock.releaseIfSafe(),true);assert.equal(fs.existsSync(p),false);
 });
 it('retains uncertain submissions and cleanup',function(){
  for(const phase of ['submission_uncertain','deletion_uncertain']){
   const p=makePath(),lock=acquireAttemptLock(p);lock.mark(phase);
   assert.equal(lock.releaseIfSafe(),false);assert.equal(fs.existsSync(p),true);assert.throws(()=>acquireAttemptLock(p),/busy/);
  }
 });
 it('releases pre-submission ownership but blocks legacy locks',function(){
  const p=makePath(),lock=acquireAttemptLock(p);assert.equal(lock.releaseIfSafe(),true);fs.writeFileSync(p,'');assert.throws(()=>acquireAttemptLock(p),/busy/);assert.equal(fs.existsSync(p),true);
 });
 function abandoned(p,phase){
  const moduleUrl=pathToFileURL(path.resolve(__dirname,'../src/textgenhub/webui/chatgpt/lib/attempt-lock.js')).href;
  const code=`import {acquireAttemptLock} from ${JSON.stringify(moduleUrl)};
    const lock=acquireAttemptLock(${JSON.stringify(p)});
    if (${JSON.stringify(phase)}!=='acquired') lock.mark('submission_uncertain');
    if (${JSON.stringify(phase)}==='finished'){lock.mark('response_observed');lock.mark('finished');}`;
  const child=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
 }
 it('reconciles only provably abandoned acquired or finished journals; retains archive',function(){
  for(const phase of ['acquired','finished']){
   const p=makePath();abandoned(p,phase);
   assert.equal(inspectAttemptLock(p).recovery_permitted,true);
   const report=reconcileAttemptLock(p);
   assert.equal(report.phase,phase);assert.equal(report.replay_permitted,false);
   assert.equal(report.response_delivery_verified,false);assert.equal(fs.existsSync(p),false);
   const files=fs.readdirSync(path.dirname(p));assert.equal(files.length,1);
   const archive=JSON.parse(fs.readFileSync(path.join(path.dirname(p),files[0]),'utf8'));
   assert.equal(archive.journal.at(-1).phase,phase);assert.equal(archive.replay_permitted,false);
   const next=acquireAttemptLock(p);assert.equal(next.releaseIfSafe(),true);
  }
 });
 it('does not reconcile dead-owner uncertain, current-owner, malformed or legacy records',function(){
  const p=makePath();abandoned(p,'submission_uncertain');
  assert.equal(inspectAttemptLock(p).state,'remote_outcome_uncertain');assert.throws(()=>reconcileAttemptLock(p));assert.equal(fs.existsSync(p),true);
  const q=makePath(),active=acquireAttemptLock(q);assert.equal(inspectAttemptLock(q).state,'owner_active_or_unknown');
  assert.throws(()=>reconcileAttemptLock(q));assert.equal(active.releaseIfSafe(),true);
  for(const data of ['', '{"schema_version":1}', '{}\n']){
   const r=makePath();fs.writeFileSync(r,data);assert.equal(inspectAttemptLock(r).recovery_permitted,false);
   assert.throws(()=>reconcileAttemptLock(r));assert.equal(fs.readFileSync(r,'utf8'),data);
  }
 });

 async function testPort(){
  const server=net.createServer();
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return server;
 }
 it('requires local attestation and archives only an empty legacy lock',async function(){
  const server=await testPort(),port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  const p=path.join(path.dirname(makePath()),'sessions.json.'+port+'.lock');
  fs.writeFileSync(p,'');
  await assert.rejects(abandonLegacyEmptyLock(p,port,{priorRunId:'123'}));
  assert.equal(fs.existsSync(p),true);
  const report=await abandonLegacyEmptyLock(p,port,{confirmedQuiescent:true,priorRunId:'123'});
  assert.equal(report.state,'legacy_abandoned');assert.equal(report.remote_completion_verified,false);
  assert.equal(report.replay_permitted,false);assert.equal(fs.existsSync(p),false);
  const archive=fs.readdirSync(path.dirname(p)).find(f=>f.includes('.abandoned.'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(path.dirname(p),archive),'utf8')).prior_run_id,'123');
 });
 it('refuses active debug listener and nonempty journal without modifying lock',async function(){
  const server=await testPort(),port=server.address().port;
  const p=path.join(path.dirname(makePath()),'sessions.json.'+port+'.lock');
  fs.writeFileSync(p,'');
  try {await assert.rejects(abandonLegacyEmptyLock(p,port,{confirmedQuiescent:true,priorRunId:'123'}));}
  finally {await new Promise(resolve=>server.close(resolve));}
  assert.equal(fs.existsSync(p),true);
  fs.writeFileSync(p,'unknown');
  await assert.rejects(abandonLegacyEmptyLock(p,port,{confirmedQuiescent:true,priorRunId:'123'}));
  assert.equal(fs.readFileSync(p,'utf8'),'unknown');
 });

 it('archives an exact dead-owner uncertain journal only after explicit local confirmation',async function(){
  const server=await testPort(),port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  const p=path.join(path.dirname(makePath()),'sessions.json.'+port+'.lock');
  abandoned(p,'submission_uncertain');
  const status=inspectAttemptLock(p);
  assert.equal(status.state,'remote_outcome_uncertain');assert.match(status.journal_sha256,/^[a-f0-9]{64}$/);
  const opts={confirmedQuiescent:true,priorRunId:'123',journalSha256:status.journal_sha256};
  await assert.rejects(abandonUncertainJournal(p,port,{...opts,confirmedQuiescent:false}));
  await assert.rejects(abandonUncertainJournal(p,port,{...opts,journalSha256:'0'.repeat(64)}), {reason:'journal_digest_mismatch'});
  assert.equal(fs.existsSync(p),true);
  const result=await abandonUncertainJournal(p,port,opts);
  assert.equal(result.state,'journal_abandoned');assert.equal(result.remote_completion_verified,false);
  assert.equal(result.replay_permitted,false);assert.equal(fs.existsSync(p),false);
  const archive=fs.readdirSync(path.dirname(p)).find(f=>f.includes('.abandoned-journal.'));
  const evidence=JSON.parse(fs.readFileSync(path.join(path.dirname(p),archive),'utf8'));
  assert.equal(evidence.journal_sha256,status.journal_sha256);
  assert.equal(evidence.journal.at(-1).phase,'submission_uncertain');
 });
 it('refuses uncertain journal recovery while its owner or browser listener is present',async function(){
  const server=await testPort(),port=server.address().port;
  const p=path.join(path.dirname(makePath()),'sessions.json.'+port+'.lock');
  abandoned(p,'submission_uncertain');
  const opts={confirmedQuiescent:true,priorRunId:'123',journalSha256:inspectAttemptLock(p).journal_sha256};
  try {await assert.rejects(abandonUncertainJournal(p,port,opts),{reason:'debug_port_in_use'});}
  finally {await new Promise(resolve=>server.close(resolve));}
  assert.equal(fs.existsSync(p),true);
  const q=path.join(path.dirname(makePath()),'sessions.json.'+port+'.lock');
  const live=acquireAttemptLock(q);live.mark('submission_uncertain');
  await assert.rejects(abandonUncertainJournal(q,port,{...opts,journalSha256:inspectAttemptLock(q).journal_sha256}),{reason:'owner_active_or_unknown'});
  assert.equal(live.releaseIfSafe(),false);assert.equal(fs.existsSync(q),true);
 });

});
