import { createHash } from 'node:crypto';
import path from 'node:path';

// Configure the same non-secret accountKey on multiple sessions when they
// share an account. Otherwise the dedicated profile defines the boundary.
export function accountIdentity(session) {
  const identity = session.accountKey ? 'account:' + session.accountKey :
    'profile:' + path.resolve(session.userDataDir || '').toLowerCase();
  return createHash('sha256').update(identity).digest('hex');
}
export function restrictionFor(registry, key) {
  return registry.accountRestrictions?.[key] || null;
}
export function recordRestriction(registry, key, state, now = Date.now()) {
  if (!['authentication_required', 'usage_limit_reached'].includes(state)) return false;
  (registry.accountRestrictions ||= {})[key] = { state, observedAt: now };
  return true;
}
