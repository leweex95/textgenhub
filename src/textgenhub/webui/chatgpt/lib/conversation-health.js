import { safeOperationDiagnostic } from './browser-operation.js';
import { createHash } from 'node:crypto';

const events = new Set(['submitted', 'completed', 'operation_error']);
const states = new Set(['prepared', 'submitted', 'generating', 'completed', 'failed',
  'submission_outcome_uncertain', 'service_unavailable', 'authentication_required',
  'usage_limit_reached', 'conversation_unavailable', 'context_exhausted']);
const tag = value => value ? createHash('sha256').update(String(value)).digest('hex').slice(0, 16) : undefined;

// Opt-in JSON lines on stderr. Only allowlisted codes and hashed identifiers leave here.
export function diagnostic(event, { state, handle, requestId, operation, errorKind } = {}) {
  if (process.env.TEXTGENHUB_DIAGNOSTICS !== '1' || !events.has(event)) return;
  console.error(JSON.stringify({ timestamp: new Date().toISOString(), event,
    ...(states.has(state) ? { state } : {}),
    ...(operation ? safeOperationDiagnostic({ operation, errorKind }) : {}), conversation: tag(handle), request: tag(requestId) }));
}

export function registrySummary(registry, health = false) {
  const conversations = Object.values(registry.conversations || {}).map(item => {
    const requests = Object.entries(item.requests || {}).map(([requestId, req]) => ({
      requestId, state: req.state || ({ complete: 'completed', uncertain: 'submission_outcome_uncertain' }[req.status] || req.status),
      observation: states.has(req.lastObservation?.state) ? req.lastObservation.state : undefined,
      submissionCount: (req.history || []).filter(event => event.state === 'submitted').length,
      observedUserTurnCount: req.observedUserTurnCount || 0,
      updatedAt: req.updatedAt || null
    }));
    return { handle: item.handle, conversationId: item.conversationId, session: item.session,
      connected: item.connected, requests };
  });
  if (!health) return { conversations };
  const counts = {};
  for (const item of conversations) for (const req of item.requests) {
    const state = states.has(req.observation) ? req.observation : states.has(req.state) ? req.state : 'unknown';
    counts[state] = (counts[state] || 0) + 1;
  }
  return { conversations: conversations.length,
    restrictedAccounts: Object.keys(registry.accountRestrictions || {}).length,
    connected: conversations.filter(c => c.connected).length, requestStates: counts,
    outstanding: conversations.reduce((n, c) => n + c.requests.filter(r => !['completed', 'failed'].includes(r.state)).length, 0) };
}
