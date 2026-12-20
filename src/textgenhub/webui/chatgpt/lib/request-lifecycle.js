import { createHash } from 'node:crypto';

export const STATES = Object.freeze([
  'prepared', 'submitted', 'generating', 'completed', 'failed',
  'submission_outcome_uncertain', 'service_unavailable', 'authentication_required',
  'usage_limit_reached', 'conversation_unavailable', 'context_exhausted'
]);
const transitions = {
  prepared: ['submission_outcome_uncertain', 'failed'],
  submission_outcome_uncertain: ['submitted', 'generating', 'completed'],
  submitted: ['generating', 'completed', 'failed'],
  generating: ['completed', 'failed'],
  completed: [], failed: []
};
export const digest = text => createHash('sha256').update(String(text).replace(/\s+/g, ' ').trim()).digest('hex');
// Accept only a rendering transformation whose digest matches the saved prompt.
export function matchesObservedPrompt(request, text) {
  const hashes = [request.promptHash, request.renderedPromptHash].filter(Boolean);
  const normalized = String(text).replace(/\s+/g, ' ').trim();
  // Long user bubbles may include the UI's trailing Show more button.
  const control = ' Show more';
  const withoutControl = normalized.endsWith(control)
    ? normalized.slice(0, -control.length) : normalized;
  const unlinked = withoutControl.replace(/\[(https:\/\/[^\s\]]+)\]\(\1\)/g, '$1');
  return [normalized, withoutControl, unlinked].some(value => hashes.includes(digest(value)) ||
    (value.endsWith(String.fromCharCode(32, 92)) && hashes.includes(digest(value.slice(0, -2)))));
}
// Only journaled completed turns may use rendering-tolerant identities.
export function historyEvidence(requests) {
  return requests.filter(r => r.state === 'completed' && r.promptHash && typeof r.response === 'string')
    .map(r => ({ promptHash: r.promptHash, renderedPromptHash: r.renderedPromptHash,
      responseHash: digest(r.response) }));
}
export function historyBaseline(snapshot, evidence) {
  return snapshot.turns.map(t => {
    if (t.role === 'user') {
      const match = evidence.find(e => matchesObservedPrompt(e, t.text));
      if (match) return digest('journal-user:' + match.promptHash);
    } else if (t.role === 'assistant') {
      const hash = digest(t.text);
      if (evidence.some(e => e.responseHash === hash)) return digest('journal-assistant:' + hash);
    }
    return digest(t.role + ':' + t.text);
  });
}
// ChatGPT may virtualize older transcript containers on navigation. Anchor to
// the latest completed journal pair and require it to occur exactly once.
export function anchoredSnapshot(snapshot, evidence) {
  if (!evidence.length) return snapshot;
  const anchor = evidence.at(-1);
  const indices = [];
  for (let i = 0; i + 1 < snapshot.turns.length; i++) {
    const user = snapshot.turns[i], assistant = snapshot.turns[i + 1];
    if (user.role === 'user' && matchesObservedPrompt(anchor, user.text) &&
        assistant.role === 'assistant' && digest(assistant.text) === anchor.responseHash) indices.push(i);
  }
  if (indices.length !== 1) return null;
  return { ...snapshot, turns: snapshot.turns.slice(indices[0]) };
}
export const baselineForRequest = (request, snapshot) => {
  if (!Array.isArray(request.baselineEvidence)) return turnBaseline(snapshot);
  const selected = request.anchoredHistory ? anchoredSnapshot(snapshot, request.baselineEvidence) : snapshot;
  return selected ? historyBaseline(selected, request.baselineEvidence) : [];
};
export function transition(request, state, now = Date.now()) {
  if (request.state === state) return;
  if (!transitions[request.state]?.includes(state)) throw new Error('Invalid request transition');
  request.state = state;
  request.updatedAt = now;
  (request.history ||= []).push({ state, at: now });
}
export function prepareRequest(item, id, prompt, baseline, now = Date.now()) {
  if (typeof id !== 'string' || !id.trim() || ['__proto__', 'constructor', 'prototype'].includes(id))
    throw new Error('Invalid request ID');
  if (Object.hasOwn(item.requests, id)) throw new Error('Request ID already exists; refusing replay');
  if (Object.values(item.requests).some(r => !['completed', 'complete', 'failed'].includes(r.state || r.status)))
    throw new Error('Conversation has an outstanding request');
  const request = { state: 'prepared', createdAt: now, updatedAt: now, promptHash: digest(prompt),
    renderedPromptHash: digest(prompt.replace(/^ {0,3}(?:`{3,}|~{3,})[^\n]*$/gm, '')),
    baseline, conversationId: item.conversationId, history: [{ state: 'prepared', at: now }] };
  item.requests[id] = request;
  return request;
}

// A response belongs to this request only when the original DOM prefix and
// the exact new user turn match. Ambiguous or truncated histories fail closed.
export function inspectTurns(request, snapshot, now = Date.now(), stableMs = 10000, stallMs = 120000) {
  if (!snapshot || !Array.isArray(snapshot.turns) ||
      snapshot.turns.some(t => !t || !['user', 'assistant'].includes(t.role) || typeof t.text !== 'string'))
    return { state: 'service_unavailable', reason: 'malformed_dom' };
  if (snapshot.problem && snapshot.problem !== 'failed') return { state: snapshot.problem };
  if (request.anchoredHistory) {
    snapshot = anchoredSnapshot(snapshot, request.baselineEvidence);
    if (!snapshot) return { state: 'submission_outcome_uncertain', reason: 'history_changed' };
  }
  const turns = snapshot.turns;
  const base = request.baseline;
  const observedBaseline = baselineForRequest(request, snapshot);
  if (!Array.isArray(base) || turns.length < base.length ||
      base.some((hash, i) => observedBaseline[i] !== hash))
    return { state: 'submission_outcome_uncertain', reason: 'history_changed' };
  const added = turns.slice(base.length);
  if (added.filter(t => t.role === 'user' && matchesObservedPrompt(request, t.text)).length > 1)
    return { state: 'submission_outcome_uncertain', reason: 'duplicate_user_turn' };
  if (!added.length || added[0].role !== 'user' || !matchesObservedPrompt(request, added[0].text) ||
      added.slice(1).some(t => t.role === 'user'))
    return { state: 'submission_outcome_uncertain', reason: 'turn_not_verified' };
  if (snapshot.problem === 'failed' && !snapshot.generating) return { state: 'failed', reason: 'generation_failed' };
  const answers = added.slice(1).filter(t => t.role === 'assistant' && t.text?.trim());
  const response = answers.at(-1)?.text;
  const hash = response ? digest(response) : null;
  if (hash !== request.lastHash) { request.lastHash = hash; request.lastChangeAt = now; }
  request.lastChangeAt ??= now;
  const idleMs = now - request.lastChangeAt;
  if (response && !snapshot.generating && idleMs >= stableMs)
    return { state: 'completed', response };
  return { state: 'generating', stalled: idleMs >= stallMs, idleMs };
}
export function applyObservation(request, observation, now = Date.now()) {
  observeState(request, observation, now);
  if (['generating', 'completed', 'failed'].includes(observation.state)) {
    if (request.state === 'submission_outcome_uncertain') transition(request, 'submitted', now);
    if (request.state !== observation.state) transition(request, observation.state, now);
    if (observation.state === 'completed') request.response = observation.response;
  }
}
export const turnBaseline = snapshot => snapshot.turns.map(t => digest(t.role + ':' + t.text));

export function classifyProblem(error) {
  if (error?.name === 'LoginRequiredError' || error?.name === 'SessionInvalidError') return 'authentication_required';
  return 'service_unavailable';
}

// Breaker state is persisted by the caller so restarts do not reset outages.
export function recordOutage(previous, now, threshold = 3, cooldownMs = 30000) {
  const failures = (previous?.failures || 0) + 1;
  return { failures, nextAttemptAt: now + Math.min(cooldownMs, 1000 * 2 ** Math.min(failures - 1, 16)),
    openUntil: failures >= threshold ? now + cooldownMs : 0 };
}
export function retryDelay(breaker, now) {
  return Math.max(0, (breaker?.nextAttemptAt || 0) - now, (breaker?.openUntil || 0) - now);
}
export function duration(value, fallback) {
  if (value === undefined) return fallback;
  const ms = Number(value);
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 86400000) throw new Error('Invalid monitoring duration');
  return ms;
}
export function observeState(request, observation, now = Date.now()) {
  const { response, ...metadata } = observation;
  request.lastObservation = { ...metadata, at: now };
  // Keep the durable submission state separate from transient service conditions.
  if (!['generating', 'completed'].includes(observation.state)) {
    const events = request.observations ||= [];
    if (events.at(-1)?.state !== observation.state) events.push(request.lastObservation);
  }
}
