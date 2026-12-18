import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

// Content-free, append-only evidence. A missing, partial or legacy record is
// never proof that an interrupted remote operation completed. No automatic
// lock takeover or browser navigation is allowed.
export function acquireAttemptLock(lockPath) {
  let fd;
  try { fd = fs.openSync(lockPath, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Browser session is busy or has a stale lock');
    throw error;
  }
  const owner = randomUUID();
  let phase = 'unknown';
  let closed = false;
  function mark(next) {
    const transitions = {
      unknown: ['acquired'],
      acquired: ['submission_uncertain', 'deletion_uncertain'],
      // A persistent submission operation can finish after the UI accepts the
      // prompt while generation remains pending in the conversation registry.
      submission_uncertain: ['response_observed', 'finished'],
      response_observed: ['deletion_uncertain', 'finished'],
      deletion_uncertain: ['finished'],
      finished: [],
    };
    if (closed || !transitions[phase]?.includes(next)) throw new Error('Invalid browser attempt phase');
    // Set unknown before write: any failed durability operation retains the lock.
    phase = 'unknown';
    const record = JSON.stringify({schema_version:1,owner,pid:process.pid,phase:next,observed_ms:Date.now()})+'\n';
    fs.writeFileSync(fd, record, {encoding:'utf8'});
    fs.fsyncSync(fd);
    phase = next;
  }
  function releaseIfSafe() {
    if (closed) return false;
    closed = true;
    try {
      const original = fs.fstatSync(fd);
      fs.closeSync(fd);
      if (!['acquired','finished'].includes(phase)) return false;
      const current = fs.lstatSync(lockPath);
      if (!current.isFile() || original.ino !== current.ino || original.dev !== current.dev) return false;
      const contents = fs.readFileSync(lockPath,'utf8');
      if (!contents.endsWith('\n') || !contents.trim().split('\n').every(line=>JSON.parse(line).owner===owner)) return false;
      fs.unlinkSync(lockPath);
      return true;
    } catch { return false; }
  }
  try { mark('acquired'); } catch (error) { try {fs.closeSync(fd);} catch {} throw error; }
  return {owner,mark,releaseIfSafe};
}

const NEXT_PHASES = {
  acquired: ['submission_uncertain', 'deletion_uncertain'],
  submission_uncertain: ['response_observed', 'finished'],
  response_observed: ['deletion_uncertain', 'finished'],
  deletion_uncertain: ['finished'],
  finished: [],
};

function readEvidence(lockPath) {
  const stat = fs.lstatSync(lockPath);
  if (!stat.isFile() || stat.size < 1 || stat.size > 16384) throw new Error('Unverifiable lock');
  const bytes = fs.readFileSync(lockPath, 'utf8');
  if (!bytes.endsWith('\n')) throw new Error('Incomplete journal');
  const rows = bytes.slice(0,-1).split('\n').map(line => JSON.parse(line));
  const first = rows[0];
  if (!first || first.phase !== 'acquired' || rows.length > 5) throw new Error('Invalid journal');
  for (let i=0;i<rows.length;i++) {
    const row=rows[i];
    if (!row || Object.keys(row).sort().join(',') !== 'observed_ms,owner,phase,pid,schema_version' ||
        row.schema_version !== 1 || typeof row.owner !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(row.owner) ||
        row.owner !== first.owner || row.pid !== first.pid || !Number.isSafeInteger(row.pid) || row.pid<=0 ||
        !Number.isSafeInteger(row.observed_ms) || row.observed_ms<=0 ||
        (i>0 && (!NEXT_PHASES[rows[i-1].phase]?.includes(row.phase) ||
         row.observed_ms<rows[i-1].observed_ms))) throw new Error('Invalid journal');
  }
  return {stat,bytes,last:rows.at(-1)};
}

function ownerGone(pid) {
  try { process.kill(pid,0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

// Only future well-formed journals with provably absent local owners can be
// reconciled automatically. Never infer remote completion from an absent PID.
export function inspectAttemptLock(lockPath) {
  let evidence;
  try { evidence=readEvidence(lockPath); }
  catch (error) {
    return {state:error.code==='ENOENT'?'absent':'legacy_or_unverifiable',recovery_permitted:false};
  }
  const {last}=evidence;
  const journal_sha256 = createHash('sha256').update(evidence.bytes,'utf8').digest('hex');
  if (!ownerGone(last.pid)) return {state:'owner_active_or_unknown',phase:last.phase,journal_sha256,recovery_permitted:false};
  const safe=['acquired','finished'].includes(last.phase);
  return {state:safe?'locally_reconcilable':'remote_outcome_uncertain',phase:last.phase,journal_sha256,recovery_permitted:safe};
}

// Only the persistent request journal can authorize recovery of its own
// interrupted submission. Archiving never authorizes replay.
export function reconcilePersistentLock(lockPath, owner) {
  if (!owner) throw new Error('Persistent lock ownership is unknown');
  const guard = lockPath + '.recovery';
  const fd = fs.openSync(guard, 'wx', 0o600);
  try {
    const evidence = readEvidence(lockPath);
    if (evidence.last.owner !== owner || evidence.last.phase !== 'submission_uncertain' ||
        !ownerGone(evidence.last.pid)) throw new Error('Persistent lock recovery denied');
    const archive = lockPath + '.persistent.' + owner + '.json';
    const payload = JSON.stringify({ owner, replayPermitted: false, journal: evidence.bytes.trim().split('\n').map(JSON.parse) }) + '\n';
    let archiveFd;
    try {
      archiveFd = fs.openSync(archive, 'wx', 0o600);
      fs.writeFileSync(archiveFd, payload);
      fs.fsyncSync(archiveFd);
    } catch (error) {
      if (error.code !== 'EEXIST' || fs.readFileSync(archive, 'utf8') !== payload) throw error;
    } finally { if (archiveFd !== undefined) fs.closeSync(archiveFd); }
    const current = readEvidence(lockPath);
    if (current.stat.ino !== evidence.stat.ino || current.stat.dev !== evidence.stat.dev ||
        current.bytes !== evidence.bytes || !ownerGone(evidence.last.pid)) throw new Error('Persistent lock changed');
    fs.unlinkSync(lockPath);
  } finally { fs.closeSync(fd); fs.unlinkSync(guard); }
}

// Read the journal once before attempting recovery of its exact registered owner.
export function reconcileRegisteredPersistentLock(lockPath, owners) {
  let evidence;
  try { evidence = readEvidence(lockPath); } catch { return false; }
  if (evidence.last.phase !== 'submission_uncertain' || !owners.includes(evidence.last.owner) ||
      !ownerGone(evidence.last.pid)) return false;
  try { reconcilePersistentLock(lockPath, evidence.last.owner); return true; } catch { return false; }
}

// Serialize recoverers independently of the original exclusive session lock.
// Archive the exact content-free evidence before unlinking, and never retry
// the original invocation. A crash or competing owner fails closed.
export function reconcileAttemptLock(lockPath) {
  const guard=lockPath+'.recovery';
  const guardFd=fs.openSync(guard,'wx',0o600);
  try {
    const evidence=readEvidence(lockPath);
    const {last}=evidence;
    if (!ownerGone(last.pid) || !['acquired','finished'].includes(last.phase)) throw new Error('Recovery denied');
    const archive=lockPath+'.reconciled.'+last.owner+'.json';
    const record=JSON.stringify({schema_version:1,owner:last.owner,pid:last.pid,
      phase:last.phase,disposition:last.phase==='acquired'?'no_submission_started':'remote_operation_finished',
      response_delivery_verified:false,replay_permitted:false,journal:JSON.parse('['+evidence.bytes.trim().split('\n').join(',')+']')})+'\n';
    let fd;
    try {
      fd=fs.openSync(archive,'wx',0o600);
      fs.writeFileSync(fd,record,{encoding:'utf8'}); fs.fsyncSync(fd);
    } catch (error) {
      if (error.code!=='EEXIST' || fs.lstatSync(archive).isFile()===false ||
          fs.readFileSync(archive,'utf8')!==record) throw error;
      // An existing identical archive may follow a prior interrupted recovery.
      const prior=fs.openSync(archive,'r+');try{fs.fsyncSync(prior);}finally{fs.closeSync(prior);}
    } finally { if(fd!==undefined)fs.closeSync(fd); }
    const current=readEvidence(lockPath);
    if (current.stat.ino!==evidence.stat.ino || current.stat.dev!==evidence.stat.dev ||
        current.bytes!==evidence.bytes || !ownerGone(last.pid)) throw new Error('Lock changed');
    fs.unlinkSync(lockPath);
    return {state:'reconciled',phase:last.phase,replay_permitted:false,response_delivery_verified:false};
  } finally {
    fs.closeSync(guardFd);
    // No other recoverer can acquire this path until we release it.
    fs.unlinkSync(guard);
  }
}

/** Operator-only abandonment of a historical empty lock. This does not
 * establish remote completion. It must not be used by unattended schedulers.
 * The operator must stop all local callers and close the dedicated browser
 * first; holding the configured loopback port prevents a concurrent listener
 * during the evidence-preserving disposition.
 */
export async function abandonLegacyEmptyLock(lockPath, port, {confirmedQuiescent=false, priorRunId}={}) {
  if (confirmedQuiescent !== true || !/^[0-9]{1,20}$/.test(priorRunId ?? '') ||
      !Number.isInteger(port) || port<1 || port>65535 ||
      !lockPath.endsWith('sessions.json.'+port+'.lock')) throw new Error('Explicit local abandonment required');
  if (!fs.lstatSync(path.dirname(lockPath)).isDirectory()) throw new Error('Invalid session directory');
  const server=net.createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen({host:'127.0.0.1',port,exclusive:true},resolve);
  });
  let guardFd;
  const guard=lockPath+'.recovery';
  try {
    guardFd=fs.openSync(guard,'wx',0o600);
    const original=fs.lstatSync(lockPath);
    if (!original.isFile() || original.size!==0) throw new Error('Not a legacy empty lock');
    const archive=lockPath+'.abandoned.'+randomUUID()+'.json';
    const record={schema_version:1,prior_run_id:priorRunId,legacy_lock_bytes:0,
      original_mtime_ms:Math.trunc(original.mtimeMs),recorded_ms:Date.now(),
      operator_confirmed_local_quiescence:true,loopback_port_reserved:true,
      disposition:'abandoned_inconclusive',remote_completion_verified:false,
      response_delivery_verified:false,replay_permitted:false};
    const fd=fs.openSync(archive,'wx',0o600);
    try {fs.writeFileSync(fd,JSON.stringify(record)+'\n',{encoding:'utf8'});fs.fsyncSync(fd);}
    finally {fs.closeSync(fd);}
    const current=fs.lstatSync(lockPath);
    if (!current.isFile() || current.size!==0 || current.ino!==original.ino ||
        current.dev!==original.dev || current.mtimeMs!==original.mtimeMs) throw new Error('Lock changed');
    fs.unlinkSync(lockPath);
    return {state:'legacy_abandoned',...record};
  } finally {
    try {if (guardFd!==undefined) {fs.closeSync(guardFd);fs.unlinkSync(guard);}}
    finally {await new Promise(resolve=>server.close(resolve));}
  }
}

/** Explicit local disposition of a well-formed abandoned uncertain journal.
 * No browser operation or replay. An operator must independently establish
 * quiescence and select the exact previously inspected journal digest.
 */
export class RecoveryDeniedError extends Error {
  constructor(reason) {
    super('Browser recovery denied');
    this.name='RecoveryDeniedError';
    this.reason=reason;
  }
}

// Only fixed codes emitted; no raw messages, local paths or journal content.
export function recoveryDenialReason(error) {
  const allowed=new Set(['invalid_confirmation_or_identity','invalid_session_directory',
    'debug_port_in_use','debug_port_unavailable','recovery_guard_present','recovery_guard_unavailable',
    'journal_absent','journal_unverifiable','owner_active_or_unknown','phase_not_uncertain',
    'journal_digest_mismatch','archive_already_exists','archive_unavailable','journal_changed']);
  return error instanceof RecoveryDeniedError && allowed.has(error.reason) ? error.reason : 'unavailable';
}

export async function abandonUncertainJournal(lockPath, port, {confirmedQuiescent=false, priorRunId, journalSha256}={}) {
  if (confirmedQuiescent !== true || !/^[0-9]{1,20}$/.test(priorRunId ?? '') ||
      !/^[a-f0-9]{64}$/.test(journalSha256 ?? '') ||
      !Number.isInteger(port) || port<1 || port>65535 ||
      !lockPath.endsWith('sessions.json.'+port+'.lock')) throw new RecoveryDeniedError('invalid_confirmation_or_identity');
  if (!fs.lstatSync(path.dirname(lockPath)).isDirectory()) throw new RecoveryDeniedError('invalid_session_directory');
  const server=net.createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{
    server.once('error',error=>reject(new RecoveryDeniedError(error.code==='EADDRINUSE'?'debug_port_in_use':'debug_port_unavailable')));
    server.listen({host:'127.0.0.1',port,exclusive:true},resolve);
  });
  let guardFd;
  const guard=lockPath+'.recovery';
  try {
    try {guardFd=fs.openSync(guard,'wx',0o600);}
    catch(error){throw new RecoveryDeniedError(error.code==='EEXIST'?'recovery_guard_present':'recovery_guard_unavailable');}
    let original;
    try {original=readEvidence(lockPath);}
    catch(error){throw new RecoveryDeniedError(error.code==='ENOENT'?'journal_absent':'journal_unverifiable');}
    const {last}=original;
    if (!ownerGone(last.pid)) throw new RecoveryDeniedError('owner_active_or_unknown');
    if (!['submission_uncertain','response_observed','deletion_uncertain'].includes(last.phase)) throw new RecoveryDeniedError('phase_not_uncertain');
    if (createHash('sha256').update(original.bytes,'utf8').digest('hex')!==journalSha256) throw new RecoveryDeniedError('journal_digest_mismatch');
    const archive=lockPath+'.abandoned-journal.'+last.owner+'.json';
    const record={schema_version:1,prior_run_id:priorRunId,journal_sha256:journalSha256,
      phase:last.phase,recorded_ms:Date.now(),operator_confirmed_local_quiescence:true,
      loopback_port_reserved:true,disposition:'abandoned_inconclusive',
      remote_completion_verified:false,response_delivery_verified:false,replay_permitted:false};
    const payload={...record,journal:original.bytes.trim().split('\n').map(JSON.parse)};
    let fd;
    try {fd=fs.openSync(archive,'wx',0o600);}
    catch(error){throw new RecoveryDeniedError(error.code==='EEXIST'?'archive_already_exists':'archive_unavailable');}
    try {fs.writeFileSync(fd,JSON.stringify(payload)+'\n',{encoding:'utf8'});fs.fsyncSync(fd);}
    finally {fs.closeSync(fd);}
    const current=readEvidence(lockPath);
    if (current.stat.ino!==original.stat.ino || current.stat.dev!==original.stat.dev ||
        current.bytes!==original.bytes || !ownerGone(last.pid)) throw new RecoveryDeniedError('journal_changed');
    fs.unlinkSync(lockPath);
    return {state:'journal_abandoned',...record};
  } finally {
    try {if (guardFd!==undefined) {fs.closeSync(guardFd);fs.unlinkSync(guard);}}
    finally {await new Promise(resolve=>server.close(resolve));}
  }
}
