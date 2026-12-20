import { turnBaseline } from './request-lifecycle.js';

// Navigation can expose transcript containers before their text is hydrated.
// Wait for a complete, quiet transcript before recording the durable baseline.
// The caller must still recheck the baseline immediately before submission.
export async function stableSnapshot(read, {
  requireTurns = true, quietMs = 1500, timeoutMs = 15000, intervalMs = 250,
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  const deadline = now() + timeoutMs;
  let previous, unchangedSince;
  do {
    const snapshot = await read();
    if (snapshot.problem || snapshot.generating) return snapshot;
    const valid = Array.isArray(snapshot.turns) &&
      (!requireTurns || snapshot.turns.length > 0) &&
      snapshot.turns.every((t, index) => ['user', 'assistant'].includes(t.role) &&
        typeof t.text === 'string' && (t.text.trim().length > 0 ||
          (t.role === 'assistant' && t.intermediate === true && !!t.identity && t.finished === false &&
           snapshot.turns.slice(index + 1).some((next, offset, rest) =>
             next.role === 'assistant' && next.finished === true &&
             !rest.slice(0, offset).some(prior => prior.role === 'user')))));
    const signature = valid ? JSON.stringify(turnBaseline(snapshot)) : undefined;
    const time = now();
    if (!valid || signature !== previous) {
      previous = signature;
      unchangedSince = time;
    } else if (time - unchangedSince >= quietMs) {
      return snapshot;
    }
    if (time >= deadline) break;
    await sleep(Math.min(intervalMs, deadline - time));
  } while (now() <= deadline);
  throw Object.assign(new Error('transcript_not_stable'), { state: 'service_unavailable' });
}

// A newly opened page may briefly expose empty historical message bodies.
// Retry reads only. A changed baseline is never accepted as equivalent.
export async function snapshotWithBaseline(read, baseline, {
  timeoutMs = 15000, intervalMs = 250, now = Date.now, hash = turnBaseline,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  const deadline = now() + timeoutMs;
  let snapshot;
  do {
    snapshot = await read();
    if (snapshot.problem || !Array.isArray(baseline) || !Array.isArray(snapshot.turns)) return snapshot;
    const hashes = hash(snapshot);
    if (baseline.every((hash, index) => hashes[index] === hash)) return snapshot;
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(intervalMs, remaining));
  } while (now() <= deadline);
  return snapshot; // The caller's exact baseline check will reject a mismatch.
}
