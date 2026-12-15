import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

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
      submission_uncertain: ['response_observed'],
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
  return {mark,releaseIfSafe};
}
