import { existsSync, readFileSync } from 'node:fs';
import { registeredBrowserOwners } from './provider-lock-owners.js';
import { acquireAttemptLock, inspectAttemptLock, reconcileAttemptLock, reconcileRegisteredPersistentLock } from './attempt-lock.js';

// Browser interruption is serialized with normal provider operations. Only
// locally proven or explicitly journaled dead owners may be reconciled.
export async function acquireQualificationLock(lockPath, registryPath, {
  timeoutMs = 30000, intervalMs = 100, sessionFile = null,
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  const deadline = now() + timeoutMs;
  do {
    try { return acquireAttemptLock(lockPath); }
    catch (error) {
      if (error.message !== 'Browser session is busy or has a stale lock') throw error;
      const evidence = inspectAttemptLock(lockPath);
      if (evidence.state === 'absent') continue;
      if (evidence.recovery_permitted) {
        try { reconcileAttemptLock(lockPath); } catch {}
      } else if (evidence.state === 'remote_outcome_uncertain') {
        try {
          const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
          const owners = Object.values(registry.conversations || {}).flatMap(c =>
            Object.values(c.requests || {}).map(r => r.lockOwner).filter(Boolean));
          reconcileRegisteredPersistentLock(lockPath, [...owners, ...(sessionFile ? registeredBrowserOwners(sessionFile) : [])]);
        } catch { /* Missing or malformed registry cannot authorize recovery. */ }
      }
      if (!existsSync(lockPath)) continue;
      if (now() >= deadline) break;
      await sleep(Math.min(intervalMs, deadline - now()));
    }
  } while (now() <= deadline);
  throw new Error('browser_lock_busy_or_unowned');
}
