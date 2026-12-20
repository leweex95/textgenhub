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
export const renderedPromptDigest = text => digest(String(text).replace(/^ {0,3}(?:`{3,}|~{3,})[^\n]*$/gm, ''));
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
// Historical code editors can hydrate differently after navigation. A secondary
// fingerprint preserves all prose and protocol JSON, masking only complete
// non-protocol code blocks. It is used solely to identify a prior journaled turn.
function historicalProseHash(text) {
  let blocks = 0;
  const prose = String(text).replace(/^(```+|~~~+)([^\n]*)\n([\s\S]*?)^\1[ \t]*$/gm, (all, fence, language) => {
    if (language.trim() === 'orchestrator-response-v1') return all;
    blocks++;
    return fence + language + '\n[historical code block]\n' + fence;
  });
  return blocks && prose.length >= 200 ? digest(prose) : null;
}
function matchingHistoricalAnswer(turn, evidence) {
  if (turn?.role !== 'assistant' || turn.intermediate) return null;
  const exact = digest(turn.text);
  const prose = turn.finished === true ? historicalProseHash(turn.text) : null;
  return evidence.find(e => e.responseHash === exact || (prose && e.proseHash === prose)) || null;
}
export function historyEvidence(requests) {
  return requests.filter(r => r.state === 'completed' && r.promptHash && typeof r.response === 'string')
    .map(r => ({ promptHash: r.promptHash, renderedPromptHash: r.renderedPromptHash,
      responseHash: digest(r.response), proseHash: historicalProseHash(r.response) }));
}
export function historyBaseline(snapshot, evidence) {
  // Agent progress containers may hydrate after their terminal answer.
  return snapshot.turns.filter(t => t.intermediate !== true).map(t => {
    if (t.role === 'user') {
      const match = evidence.find(e => matchesObservedPrompt(e, t.text));
      if (match) return digest('journal-user:' + match.promptHash);
    } else {
      const match = matchingHistoricalAnswer(t, evidence);
      if (match) return digest('journal-assistant:' + match.responseHash);
    }
    return turnFingerprint(t);
  });
}
export function anchoredSnapshot(snapshot, evidence) {
  if (!evidence.length) return snapshot;
  const anchor = evidence.at(-1), indices = [];
  for (let i = 0; i + 1 < snapshot.turns.length; i++) {
    const user = snapshot.turns[i];
    if (user.role !== 'user' || !matchesObservedPrompt(anchor, user.text)) continue;
    let j = i + 1;
    while (snapshot.turns[j]?.role === 'assistant' && snapshot.turns[j].intermediate) j++;
    if (matchingHistoricalAnswer(snapshot.turns[j], [anchor])) indices.push(i);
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
    renderedPromptHash: renderedPromptDigest(prompt),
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
  const end = baselineEnd(request, turns);
  if (end < 0)
    return { state: 'submission_outcome_uncertain', reason: 'history_changed' };
  const added = turns.slice(end);
  const matchesPrompt = t => t.role === 'user' &&
    matchesObservedPrompt(request, t.text);
  const matchingTurns = added.filter(matchesPrompt).length;
  request.observedUserTurnCount = Math.max(request.observedUserTurnCount || 0, matchingTurns);
  if (matchingTurns > 1)
    return { state: 'submission_outcome_uncertain', reason: 'duplicate_user_turn' };
  if (!added.length || !matchesPrompt(added[0]) ||
      added.slice(1).some(t => t.role === 'user'))
    return { state: 'submission_outcome_uncertain', reason: 'turn_not_verified' };
  if (snapshot.problem === 'failed' && !snapshot.generating) return { state: 'failed', reason: 'generation_failed' };
  const answer = added.at(-1)?.role === 'assistant' ? added.at(-1) : null;
  const response = answer?.text?.trim() ? answer.text : null;
  const hash = response ? digest(response) : null;
  if (hash !== request.lastHash) { request.lastHash = hash; request.lastChangeAt = now; }
  request.lastChangeAt ??= now;
  const idleMs = now - request.lastChangeAt;
  // An agent progress turn can pause without a visible stop button.
  if (added.at(-1)?.intermediate === true)
    return { state: 'generating', stalled: idleMs >= stallMs, idleMs };
  if (response && answer.finished === true && !snapshot.generating && idleMs >= stableMs)
    return { state: 'completed', response };
  if (!snapshot.generating && idleMs >= stableMs)
    return { state: 'submission_outcome_uncertain', reason: 'completion_unverified', idleMs };
  return { state: 'generating', stalled: idleMs >= stallMs, idleMs };
}
export function applyObservation(request, observation, now = Date.now()) {
  observeState(request, observation, now);
  if (['generating', 'completed', 'failed'].includes(observation.state)) {
    if (request.state === 'submission_outcome_uncertain') transition(request, 'submitted', now);
    if (request.state !== observation.state) transition(request, observation.state, now);
    if (observation.state === 'completed') {
      request.response = observation.response;
      request.completionEvidence = 'terminal_turn';
    }
  }
}
// Rendered assistant Markdown can change as code and diagrams hydrate. Stable
// transcript keys identify prior assistant turns without depending on that markup.
const turnFingerprint = t => digest(t.role + ':' +
  (t.role === 'assistant' && t.identity ? 'id:' + t.identity : t.text));
export const turnBaseline = snapshot => snapshot.turns.map(turnFingerprint);

function fingerprintMatches(hash, turn, evidence) {
  return !!turn && ((Array.isArray(evidence) && historyBaseline({ turns: [turn] }, evidence)[0] === hash) || turnFingerprint(turn) === hash || digest(turn.role + ':' + turn.text) === hash ||
    (turn.legacyText && digest(turn.role + ':' + turn.legacyText) === hash));
}

// ChatGPT may virtualize older turns. Anchor the visible suffix to the saved
// history using at least the preceding user and assistant identities.
export function baselineEnd(request, turns) {
  if (request.anchoredHistory) {
    const selected = anchoredSnapshot({ turns }, request.baselineEvidence || []);
    if (!selected) return -1;
    const end = baselineEnd({ ...request, anchoredHistory: false }, selected.turns);
    return end < 0 ? -1 : turns.length - selected.turns.length + end;
  }
  const base = request.baseline;
  if (!Array.isArray(base) || !Array.isArray(turns)) return -1;
  if (!base.length) return 0;
  let index = 0, matchedPrefix = true;
  for (const hash of base) {
    while (turns[index]?.intermediate === true) index++;
    if (!fingerprintMatches(hash, turns[index], request.baselineEvidence)) { matchedPrefix = false; break; }
    index++;
  }
  if (matchedPrefix) return index;
  const candidates = [];
  for (let end = 2; end <= turns.length; end++) {
    if (turns[end - 2].role !== 'user' || turns[end - 1].role !== 'assistant') continue;
    let b = base.length - 1, t = end - 1, matched = 0;
    while (b >= 0 && t >= 0 && fingerprintMatches(base[b], turns[t], request.baselineEvidence)) { b--; t--; matched++; }
    if (matched >= 2 && (b < 0 || t < 0)) candidates.push(end);
  }
  return candidates.length === 1 ? candidates[0] : -1;
}
export const baselineMatches = (request, turns) => baselineEnd(request, turns) >= 0;

export function requestHydrated(request, turns) {
  const end = baselineEnd(request, turns);
  if (end < 0) return false;
  const added = turns.slice(end);
  const last = added.at(-1);
  return added[0]?.role === 'user' && matchesObservedPrompt(request, added[0].text) &&
    last?.role === 'assistant' && (last.intermediate === true || !!last.text?.trim());
}

export function submissionObserved(request, snapshot) {
  if (!snapshot || !Array.isArray(snapshot.turns) || snapshot.problem) return false;
  const { turns } = snapshot;
  const end = baselineEnd(request, turns);
  if (end < 0 || turns.length <= end) return false;
  const added = turns.slice(end);
  return added[0]?.role === 'user' && matchesObservedPrompt(request, added[0].text) &&
    added.filter(t => t.role === 'user').length === 1 && added.some(t => t.role === 'assistant');
}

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
