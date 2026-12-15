const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
describe('Durable browser invocation lock', function () {
 let acquireAttemptLock, dirs;
 before(async function () { ({acquireAttemptLock}=await import('../src/textgenhub/webui/chatgpt/lib/attempt-lock.js')); });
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
});
