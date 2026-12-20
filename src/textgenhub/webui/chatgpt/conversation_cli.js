#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { composerSelectors, readComposerText } from './lib/composer.js';
import { runBrowserOperation, safeOperationDiagnostic } from './lib/browser-operation.js';
import { readConversationDom } from './lib/conversation-dom.js';
import { readChatOpenBlock, chatBlockHold, activeChatHold } from './lib/chat-open-block.js';
import { stableSnapshot } from './lib/snapshot-stability.js';
import { globalLogger } from './lib/logger.js';
import { registeredBrowserOwners } from './lib/provider-lock-owners.js';
import { diagnostic, registrySummary } from './lib/conversation-health.js';
import { acquireAttemptLock, inspectAttemptLock, reconcileAttemptLock, reconcilePersistentLock, reconcileRegisteredPersistentLock } from './lib/attempt-lock.js';
import { connectToExistingChrome, launchControlledChromium, ensureLoggedIn, prepareComposerAndSubmit } from './lib/index.js';
import { conversationIdFrom, createHandle, attachHandle, assertIdentity, snapshotMatchesIdentity } from './lib/conversation-store.js';
import { prepareRequest, transition, inspectTurns, turnBaseline, historyEvidence, historyBaseline, anchoredSnapshot, classifyProblem, recordOutage, retryDelay, duration, applyObservation, observeState, digest, renderedPromptDigest, submissionObserved, requestHydrated, baselineEnd, matchesObservedPrompt } from './lib/request-lifecycle.js';
import { accountIdentity, restrictionFor, recordRestriction } from './lib/account-restrictions.js';
import { managedPage, closeOtherPages, requiresConversationNavigation, recoverSuspendedNavigation } from './lib/managed-page.js';

// The persistent interface emits its own content-free diagnostics.
globalLogger.log = () => {};

const sessionsPath = process.env.TEXTGENHUB_SESSIONS_FILE ? path.resolve(process.env.TEXTGENHUB_SESSIONS_FILE) : process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE, 'AppData', 'Local'), 'textgenhub', 'sessions.json')
  : path.join(process.env.HOME || '/tmp', '.local/share/textgenhub/sessions.json');
const registryPath = process.env.TEXTGENHUB_CONVERSATIONS || path.join(path.dirname(sessionsPath), 'conversations.json');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function readRegistry() {
  try { return JSON.parse(fs.readFileSync(registryPath, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return { conversations: {} }; throw error; }
}
function writeRegistry(data) {
  const temp = registryPath + '.' + process.pid + '.tmp';
  const fd = fs.openSync(temp, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temp, registryPath);
}
async function takeLock(file, timeout = 120000, recover = null) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + timeout;
  do {
    try { return acquireAttemptLock(file); }
    catch (error) {
      // Another owner can release the file between exclusive open and inspection.
      if (!fs.existsSync(file)) {
        if (error.message === 'Browser session is busy or has a stale lock' && Date.now() < deadline) continue;
        throw error;
      }
      const evidence = inspectAttemptLock(file);
      if (recover && evidence.state === 'remote_outcome_uncertain') {
        const recovered = await recover();
        if (!recovered && fs.existsSync(file)) throw fail('service_unavailable', 'browser_lock_unowned');
      }
      if (evidence.recovery_permitted) {
        try { reconcileAttemptLock(file); } catch {}
      }
      if (Date.now() >= deadline) throw fail('service_unavailable', 'operation_lock_busy');
      await sleep(100);
    }
  } while (true);
}
const registryLock = () => takeLock(registryPath + '.lock');
async function transaction(action) {
  const guard = await registryLock();
  try { return action(readRegistry()); } finally { guard.releaseIfSafe(); }
}
const identityKey = item => createHash('sha256').update(item.conversationId || item.handle).digest('hex');
function getSession(index) {
  const sessions = JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions || [];
  const session = sessions.find(s => s.index === index);
  if (!session) throw new Error('Configured ChatGPT session not found');
  return session;
}
async function connected(session) {
  const port = session.debugPort || 9222;
  try {
    return await connectToExistingChrome({ browserURL: 'http://127.0.0.1:' + port, createPageIfMissing: true });
  } catch {
    return await launchControlledChromium({ userDataDir: session.userDataDir, debugPort: port, headless: false });
  }
}
async function verifyProfile(browser, session) {
  if (!session.userDataDir) throw fail('service_unavailable', 'profile_not_configured');
  const diagnostic = await browser.newPage();
  try {
    await diagnostic.goto('chrome://version/', { waitUntil: 'domcontentloaded', timeout: 10000 });
    const profile = await diagnostic.$eval('#profile_path', e => e.textContent.trim());
    const actual = path.resolve(path.dirname(profile));
    const expected = path.resolve(session.userDataDir);
    if ((process.platform === 'win32' ? actual.toLowerCase() : actual) !==
        (process.platform === 'win32' ? expected.toLowerCase() : expected))
      throw fail('service_unavailable', 'profile_mismatch');
  } finally { await diagnostic.close().catch(() => {}); }
}
async function snapshot(page, item) {
  const block = await runBrowserOperation('dom_snapshot', () => page.evaluate(readChatOpenBlock));
  if (block) throw Object.assign(fail('conversation_unavailable', 'provider_chat_open_block'), { block });
  const dom = await runBrowserOperation('dom_snapshot', () => page.evaluate(readConversationDom));
  if (!snapshotMatchesIdentity(item, dom.url)) throw fail('conversation_unavailable', 'identity_mismatch');
  return dom;
}
function result(handle, requestId, item, state, extra = {}) {
  // Keep the original T1 status spelling for existing callers.
  return { handle, requestId, conversationId: item.conversationId, state,
    status: state === 'completed' ? 'complete' : state, ...extra };
}
function fail(state, reason) {
  return Object.assign(new Error(reason), { state });
}
async function openPage(browser, item, fresh, reloadForSubmission = false) {
  const page = await managedPage(browser, item.conversationId, conversationIdFrom);
  if (item.conversationId) {
    if (requiresConversationNavigation(conversationIdFrom(page.url()), item.conversationId, reloadForSubmission)) {
      const response = await page.goto('https://chatgpt.com/c/' + item.conversationId, { waitUntil: 'domcontentloaded', timeout: 60000 });
      if (response?.status() >= 500) throw fail('service_unavailable', 'service_error');
      if (response?.status() === 404 || response?.status() === 410) throw fail('conversation_unavailable', 'conversation_not_found');
    }
    await ensureLoggedIn(page);
    const block = await page.evaluate(readChatOpenBlock);
    if (block) throw Object.assign(fail('conversation_unavailable', 'provider_chat_open_block'), { block });
    if (conversationIdFrom(page.url()) !== item.conversationId) throw fail('conversation_unavailable', 'identity_mismatch');
    try {
      await page.waitForSelector('main [data-message-author-role], main [data-conversation-role]', { timeout: 60000 });
    } catch (error) {
      const delayedBlock = await page.evaluate(readChatOpenBlock);
      if (delayedBlock) throw Object.assign(fail('conversation_unavailable', 'provider_chat_open_block'), { block: delayedBlock });
      throw error;
    }
  } else {
    if (!fresh) throw fail('submission_outcome_uncertain', 'conversation_identity_unknown');
    await page.goto('https://chatgpt.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await ensureLoggedIn(page);
    if (page.url() !== 'https://chatgpt.com/') throw fail('conversation_unavailable', 'fresh_page_unverified');
  }
  await closeOtherPages(browser, page);
  return page;
}
// A loaded transcript can still be hydrating its code blocks or agent turns.
// Capture the submission baseline only after the terminal transcript is stable.
async function stableBaseline(page, item) {
  const dom = await stableSnapshot(() => snapshot(page, item), { requireTurns: !!item.conversationId });
  if (dom.problem || dom.generating) return dom;
  const last = dom.turns.at(-1);
  if (last && (last.role !== 'assistant' || last.finished !== true))
    throw fail('submission_outcome_uncertain', 'previous_generation_active');
  return dom;
}
// After a browser restart the transcript can render incrementally. Wait for the
// saved prefix and addressed user turn before classifying a changed history.
async function requestSnapshot(page, item, req) {
  const deadline = Date.now() + 45000;
  let dom;
  do {
    dom = await snapshot(page, item);
    if (dom.problem || requestHydrated(req, dom.turns)) return dom;
    await sleep(500);
  } while (Date.now() < deadline);
  return dom;
}
function migrate(req) {
  if (req.state) return req;
  req.state = ({ complete: 'completed', submitted: 'submitted', uncertain: 'submission_outcome_uncertain' })[req.status] || 'submission_outcome_uncertain';
  return req;
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  const options = Object.fromEntries(args.reduce((acc, arg, i) => { if (arg.startsWith('--')) acc.push([arg.slice(2), args[i + 1]]); return acc; }, []));
  let operationLock, targetLock, accountLock, browserLock, browser;
  try {
    if (command === 'restriction-clear') {
      if (!Object.hasOwn(options, 'confirm-provider-available')) throw new Error('Provider availability confirmation required');
      const session = getSession(Number(options.session || 0));
      const key = accountIdentity(session);
      accountLock = await takeLock(registryPath + '.account.' + key + '.lock');
      browserLock = await takeLock(sessionsPath + '.' + (session.debugPort || 9222) + '.lock');
      try {
        ({ browser } = await connected(session));
        await verifyProfile(browser, session);
        const page = await browser.newPage();
        try {
          await page.goto('https://chatgpt.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
          await ensureLoggedIn(page);
          const dom = await snapshot(page, {});
          if (dom.problem) throw fail(dom.problem, 'service_condition');
        } finally { await page.close().catch(() => {}); }
        return await transaction(registry => {
          if (registry.accountRestrictions) delete registry.accountRestrictions[key];
          writeRegistry(registry);
          return { cleared: true };
        });
      } finally {
        if (browser) { await browser.disconnect().catch(() => {}); browser = null; }
        browserLock.releaseIfSafe(); browserLock = null;
      }
    }
    if (command === 'list' || command === 'health')
      return await transaction(registry => registrySummary(registry, command === 'health'));
    if (command === 'create' || command === 'attach') {
      return await transaction(registry => {
        const session = Number(options.session || 0);
        if (!Number.isSafeInteger(session) || session < 0) throw new Error('Invalid session');
        const item = command === 'create' ? createHandle(registry, session) : attachHandle(registry, options.url || options.id, session);
        writeRegistry(registry);
        return { handle: item.handle, conversationId: item.conversationId };
      });
    }
    const handle = options.handle;
    const lookup = registry => {
      if (!handle || !Object.hasOwn(registry.conversations, handle)) throw new Error('Persistent conversation handle not found');
      return registry.conversations[handle];
    };
    const initial = await transaction(lookup);
    // ponytail: serialize operations per addressed conversation, including aliases.
    // Browser locks separately serialize DOM work on a shared debug port.
    operationLock = await takeLock(registryPath + '.conversation.' + identityKey(initial) + '.lock');
    const registry = await transaction(r => r);
    const item = lookup(registry);
    if (identityKey(initial) !== identityKey(item)) throw fail('service_unavailable', 'conversation_identity_changed');
    const save = async () => transaction(latest => {
      latest.conversations[handle] = item;
      writeRegistry(latest);
    });
    // Persist the provider's refusal across processes. A timed hold permits a
    // fresh identity-verified check after expiry; an untimed hold needs clearance.
    const currentChatHold = () => item.chatBlockHold || (item.conversationId && Object.values(registry.conversations)
      .find(c => c.conversationId === item.conversationId && activeChatHold(c.chatBlockHold))?.chatBlockHold);
    const setChatHold = async hold => transaction(latest => {
      for (const c of Object.values(latest.conversations)) {
        if (c.handle !== handle && (!item.conversationId || c.conversationId !== item.conversationId)) continue;
        if (hold) c.chatBlockHold = hold; else delete c.chatBlockHold;
      }
      if (hold) item.chatBlockHold = hold; else delete item.chatBlockHold;
      writeRegistry(latest);
    });
    const checkChatHold = () => {
      const hold = activeChatHold(currentChatHold());
      if (hold) throw Object.assign(fail(hold.state, hold.reason), { hold });
    };
    const openVerifiedPage = async (...args) => {
      checkChatHold();
      try {
        const page = await openPage(...args);
        if (currentChatHold()) await setChatHold(null);
        return page;
      } catch (error) {
        if (error.block) {
          const hold = chatBlockHold(error.block);
          await setChatHold(hold);
          error.hold = activeChatHold(hold);
        }
        throw error;
      }
    };
    if (command === 'chat-block-clear') {
      if (!Object.hasOwn(options, 'confirm-chat-available')) throw new Error('Chat availability confirmation required');
      if (activeChatHold(currentChatHold())?.retryAt)
        throw fail('conversation_unavailable', 'provider_retry_time_not_reached');
      await setChatHold(null);
      return { handle, cleared: true };
    }
    if (command === 'recover-created') {
      // Explicit operator-supplied identity for an interrupted first submission.
      // The original prompt must match the durable hash and the sole remote turn.
      const req = item.requests[options['request-id']];
      const candidate = conversationIdFrom(options.id || options.url);
      const prompt = fs.readFileSync(0, 'utf8');
      if (item.conversationId || !candidate || !req || req.state !== 'submission_outcome_uncertain' ||
          !Array.isArray(req.baseline) || req.baseline.length || digest(prompt) !== req.promptHash ||
          Object.values(registry.conversations).some(c => c.handle !== handle && c.conversationId === candidate))
        throw fail('submission_outcome_uncertain', 'creation_recovery_denied');
      targetLock = await takeLock(registryPath + '.conversation.' + identityKey({ conversationId: candidate }) + '.lock');
      const session = getSession(item.session);
      const lockPath = sessionsPath + '.' + (session.debugPort || 9222) + '.lock';
      if (req.lockOwner && fs.existsSync(lockPath)) {
        try { reconcilePersistentLock(lockPath, req.lockOwner); } catch {}
      }
      accountLock = await takeLock(registryPath + '.account.' + accountIdentity(session) + '.lock');
      browserLock = await takeLock(lockPath);
      try {
        ({ browser } = await connected(session));
        await verifyProfile(browser, session);
        const addressed = { ...item, conversationId: candidate };
        const page = await openVerifiedPage(browser, addressed, false);
        const dom = await snapshot(page, addressed);
        if (dom.turns.filter(t => t.role === 'user').length !== 1 || dom.turns[0]?.role !== 'user' ||
            digest(dom.turns[0].text) !== renderedPromptDigest(prompt))
          throw fail('submission_outcome_uncertain', 'creation_turn_unverified');
        item.conversationId = candidate;
        item.conversationUrl = 'https://chatgpt.com/c/' + candidate;
        req.conversationId = candidate;
        req.renderedPromptHash = renderedPromptDigest(prompt);
        transition(req, 'submitted');
        await save();
        return result(handle, options['request-id'], item, 'submitted');
      } finally {
        if (browser) { await browser.disconnect().catch(() => {}); browser = null; }
        browserLock.releaseIfSafe(); browserLock = null;
        accountLock.releaseIfSafe(); accountLock = null;
      }
    }
    if (command === 'verify' || command === 'confirm-unsubmitted') {
      if (!item.conversationId) throw fail('conversation_unavailable', 'conversation_identity_unknown');
      const checkId = options['request-id'];
      if (command === 'confirm-unsubmitted') {
        if (!checkId) throw new Error('Request ID is required');
        const recorded = Object.values(registry.conversations).some(c => c.conversationId === item.conversationId &&
          Object.hasOwn(c.requests || {}, checkId));
        if (recorded) return { confirmedUnsubmitted: false };
      }
      checkChatHold();
      const session = getSession(item.session);
      accountLock = await takeLock(registryPath + '.account.' + accountIdentity(session) + '.lock');
      browserLock = await takeLock(sessionsPath + '.' + (session.debugPort || 9222) + '.lock');
      try {
        ({ browser } = await runBrowserOperation('browser_connection', () => connected(session)));
        await runBrowserOperation('profile_verification', () => verifyProfile(browser, session));
        // A suspended tab can retain its URL while its renderer is unusable.
        const page = await recoverSuspendedNavigation(force =>
          runBrowserOperation('conversation_navigation', () => openVerifiedPage(browser, item, false, force)));
        const dom = command === 'confirm-unsubmitted' ? await stableBaseline(page, item) : await snapshot(page, item);
        if (command === 'confirm-unsubmitted') {
          const prompt = fs.readFileSync(0, 'utf8');
          if (!prompt.trim()) throw new Error('Prompt is required');
          const expected = { promptHash: digest(prompt), renderedPromptHash: renderedPromptDigest(prompt) };
          return { confirmedUnsubmitted: !dom.turns.some(t => t.role === 'user' && matchesObservedPrompt(expected, t.text)) };
        }
        const visibleConversationIds = Object.hasOwn(options, 'include-visible')
          ? [...new Set((await browser.pages()).map(p => conversationIdFrom(p.url())).filter(Boolean))] : undefined;
        return { handle, conversationId: item.conversationId, verified: true, visibleConversationIds };
      } catch (error) {
        if (error.block && !error.hold) {
          const hold = chatBlockHold(error.block);
          await setChatHold(hold);
          error.hold = activeChatHold(hold);
        }
        if (error.state) throw error;
        if (classifyProblem(error) === 'authentication_required') throw fail('authentication_required', 'authentication');
        const diagnostic = safeOperationDiagnostic(error);
        throw Object.assign(fail('service_unavailable', 'browser_verification_interrupted'), diagnostic);
      } finally {
        if (browser) { await browser.disconnect().catch(() => {}); browser = null; }
        browserLock.releaseIfSafe(); browserLock = null;
        accountLock.releaseIfSafe(); accountLock = null;
      }
    }
    if (command === 'disconnect') { item.connected = false; await save(); return { handle, disconnected: true }; }
    if (!['submit', 'status', 'retrieve'].includes(command)) throw new Error('Unknown conversation command');
    const id = options['request-id'];
    if (!id) throw new Error('Request ID is required');
    let req = Object.hasOwn(item.requests, id) ? migrate(item.requests[id]) : null;
    if (command !== 'submit' && !req) throw new Error('Request ID not found');
    if (command === 'submit') {
      if (req) throw fail(req.state === 'submission_outcome_uncertain' ? req.state : 'failed', 'Request ID already exists; refusing replay');
      // Different handles for the same conversation share the same admission rule.
      for (const other of Object.values(registry.conversations)) {
        if (other !== item && item.conversationId && other.conversationId === item.conversationId && Object.hasOwn(other.requests, id))
          throw fail('failed', 'Request ID already exists; refusing replay');
        if (other !== item && item.conversationId && other.conversationId === item.conversationId &&
            Object.values(other.requests).some(r => !['completed', 'complete', 'failed'].includes(r.state || r.status)))
          throw fail('submission_outcome_uncertain', 'Conversation has an outstanding request');
      }
    } else {
      if (req.state === 'prepared') {
        transition(req, 'failed');
        await save();
      }
      if (req.state === 'completed' && typeof req.response === 'string' && req.completionEvidence === 'terminal_turn')
        return command === 'retrieve' ? { ...result(handle, id, item, 'completed'), response: req.response } : result(handle, id, item, 'completed');
      if (req.state === 'completed' && !req.promptHash)
        return result(handle, id, item, 'submission_outcome_uncertain', { reason: 'legacy_request_unverifiable' });
      if (req.state === 'failed') return result(handle, id, item, 'failed');
      if (!item.conversationId || (req.conversationId && req.conversationId !== item.conversationId))
        return result(handle, id, item, 'submission_outcome_uncertain', { reason: 'conversation_identity_unknown' });
    }
    const hold = activeChatHold(currentChatHold());
    if (hold) {
      if (command === 'submit') throw Object.assign(fail(hold.state, hold.reason), { hold });
      return result(handle, id, item, hold.state, hold);
    }
    const session = getSession(item.session);
    const accountKey = accountIdentity(session);
    const lockPath = sessionsPath + '.' + (session.debugPort || 9222) + '.lock';
    // Recover only the exact lock owned by this persisted persistent submission.
    if (req?.lockOwner && fs.existsSync(lockPath)) {
      try { reconcilePersistentLock(lockPath, req.lockOwner); } catch {}
    }
    if (fs.existsSync(lockPath) && inspectAttemptLock(lockPath).recovery_permitted) {
      try { reconcileAttemptLock(lockPath); } catch {}
    }
    if (command !== 'submit' && retryDelay(item.breaker, Date.now()) > 0)
      return result(handle, id, item, 'service_unavailable', { retryAfterMs: retryDelay(item.breaker, Date.now()) });
    const attempts = command === 'submit' ? 1 : 3;
    for (let attempt = 0; attempt < attempts; attempt++) {
      let phase = 'connect';
      try {
        accountLock = await takeLock(registryPath + '.account.' + accountKey + '.lock');
        const restriction = await transaction(r => restrictionFor(r, accountKey));
        if (command === 'submit' && restriction) throw fail(restriction.state, 'account_restriction');
        browserLock = await runBrowserOperation('browser_lock', () => takeLock(lockPath, 15000, async () => {
          // A different conversation may own an interrupted submission on this port.
          // Only the exact persisted owner can authorize archiving its dead lock.
          const owners = await transaction(r => Object.values(r.conversations).flatMap(c =>
            Object.values(c.requests || {}).map(q => q.lockOwner).filter(Boolean)));
          return reconcileRegisteredPersistentLock(lockPath, [...owners, ...registeredBrowserOwners(sessionsPath)]);
        }));
        phase = 'connect';
        ({ browser } = await runBrowserOperation('browser_connection', () => connected(session)));
        phase = 'profile';
        await runBrowserOperation('profile_verification', () => verifyProfile(browser, session));
        phase = 'open';
        const navigate = force => runBrowserOperation('conversation_navigation', () =>
          openVerifiedPage(browser, item, command === 'submit' && !item.conversationId, force || command === 'submit'));
        const page = command === 'submit' ? await navigate(true) : await recoverSuspendedNavigation(navigate);
        phase = 'observe';
        if (command === 'submit') {
          phase = 'baseline';
          const prompt = fs.readFileSync(0, 'utf8');
          if (!prompt.trim()) throw fail('failed', 'Prompt is required');
          const before = await stableBaseline(page, item);
          if (before.problem) throw fail(before.problem, 'service_condition');
          if (before.generating) throw fail('submission_outcome_uncertain', 'previous_generation_active');
          if (item.conversationId) assertIdentity(item, conversationIdFrom(page.url()));
          const related = Object.values(registry.conversations).filter(c => c.handle === item.handle ||
            (item.conversationId && c.conversationId === item.conversationId));
          const evidence = historyEvidence(related.flatMap(c => Object.values(c.requests))
            .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)));
          const selected = anchoredSnapshot(before, evidence);
          if (!selected) throw fail('service_unavailable', 'history_anchor_unverified');
          req = prepareRequest(item, id, prompt, historyBaseline(selected, evidence));
          req.baselineEvidence = evidence;
          req.anchoredHistory = true;
          req.lockOwner = browserLock.owner;
          await save();
          phase = 'composer';
          await runBrowserOperation('composer_preparation', () => prepareComposerAndSubmit(page, prompt, false, null, async () => {
            phase = 'pre_submit_validation';
            await closeOtherPages(browser, page);
            if (item.conversationId) assertIdentity(item, conversationIdFrom(page.url()));
            else if (page.url() !== 'https://chatgpt.com/') throw new Error('Fresh conversation changed');
            const current = await snapshot(page, item);
            if (current.generating || current.problem || baselineEnd(req, current.turns) !== current.turns.length)
              throw fail('submission_outcome_uncertain', 'history_changed_before_submit');
            const composer = await page.evaluate(readComposerText, composerSelectors);
            if (!matchesObservedPrompt(req, composer)) throw fail('submission_outcome_uncertain', 'composer_prompt_mismatch');
            transition(req, 'submission_outcome_uncertain');
            await save();
            browserLock.mark('submission_uncertain');
            phase = 'submit';
          }, 'button'));
          phase = 'acknowledgement';
          if (!item.conversationId) {
            await page.waitForFunction(() => /^https:\/\/(chatgpt\.com|chat\.openai\.com)\/c\/[a-f0-9-]+/i.test(location.href),
              { timeout: 30000 });
          }
          const afterId = conversationIdFrom(page.url());
          if (!afterId || (item.conversationId && afterId !== item.conversationId))
            throw fail('submission_outcome_uncertain', 'conversation_identity_unknown');
          // Persist an explicitly observed new identity before waiting for UI hydration.
          item.conversationId = afterId;
          item.conversationUrl = 'https://chatgpt.com/c/' + afterId;
          req.conversationId = afterId;
          await save();
          const deadline = Date.now() + 180000;
          let acknowledged = false;
          while (Date.now() < deadline) {
            const dom = await snapshot(page, { conversationId: afterId });
            if (submissionObserved(req, dom)) { acknowledged = true; break; }
            await sleep(500);
          }
          if (!acknowledged) throw fail('submission_outcome_uncertain', 'user_turn_unverified');
          transition(req, 'submitted');
          await save();
          diagnostic('submitted', { handle: item.handle, requestId: id });
          browserLock.mark('finished');
          return result(handle, id, item, 'submitted');
        }
        // Legacy records without a prompt hash cannot establish turn ownership.
        if (!req.promptHash) {
          return result(handle, id, item, 'submission_outcome_uncertain', { reason: 'legacy_request_unverifiable' });
        }
        if (conversationIdFrom(page.url()) !== item.conversationId)
          throw fail('conversation_unavailable', 'identity_mismatch');
        const observation = inspectTurns(req, await requestSnapshot(page, item, req), Date.now(), duration(options['stable-ms'], 10000),
          duration(options['stall-ms'], 120000));
        if (['authentication_required', 'usage_limit_reached'].includes(observation.state)) {
          await transaction(r => { recordRestriction(r, accountKey, observation.state); writeRegistry(r); });
        }
        if (observation.state === 'service_unavailable') throw fail('service_unavailable', 'malformed_or_unavailable_service');
        if (observation.state === 'conversation_unavailable') throw fail('conversation_unavailable', 'conversation_temporarily_inaccessible');
        if (req.state === 'completed' && observation.state !== 'completed') {
          observeState(req, observation);
          await save();
          return result(handle, id, item, 'submission_outcome_uncertain', { reason: 'completion_unverified' });
        }
        applyObservation(req, observation);
        if (observation.state === 'completed') diagnostic('completed', { handle: item.handle, requestId: id });
        if (observation.state === 'completed') {
          delete item.breaker;
          await save();
          return command === 'retrieve' ? { ...result(handle, id, item, 'completed'), response: req.response } : result(handle, id, item, 'completed');
        }
        delete item.breaker;
        await save();
        if (restriction && ['generating', 'submission_outcome_uncertain'].includes(observation.state))
          return result(handle, id, item, restriction.state, { reason: 'account_restriction', observationState: observation.state });
        if (command === 'retrieve') return result(handle, id, item, observation.state, { ...observation, ready: false });
        return result(handle, id, item, observation.state, observation);
      } catch (error) {
        if (error.block && !error.hold) {
          const hold = chatBlockHold(error.block);
          await setChatHold(hold);
          error.hold = activeChatHold(hold);
        }
        const state = error.state || classifyProblem(error);
        if (error.hold) {
          if (command === 'submit') throw error;
          if (req && req.state !== 'failed') { observeState(req, error.hold); await save(); }
          return result(handle, id, item, state, error.hold);
        }
        // The click is reachable only after the durable uncertainty transition.
        // A still-prepared request therefore never reached the submit boundary.
        if (command === 'submit' && req?.state === 'prepared') {
          transition(req, 'failed');
          observeState(req, { state: 'failed', reason: 'pre_submission_failed' });
          await save();
        }
        if (['authentication_required', 'usage_limit_reached'].includes(state)) {
          await transaction(r => { recordRestriction(r, accountKey, state); writeRegistry(r); });
        }
        const safe = safeOperationDiagnostic(error);
        diagnostic('operation_error', { state, handle: item.handle, operation: safe.operation, errorKind: safe.errorKind });
        // Local ownership contention is not a provider outage. Never open the
        // service breaker or change request state merely because a lock is busy.
        if (state === 'service_unavailable' && ['operation_lock_busy', 'browser_lock_unowned'].includes(error.message)) {
          if (command === 'submit') throw fail(state, error.message);
          return result(handle, id, item, state, { reason: error.message, retryAfterMs: 2000 });
        }
        if (error.state && ['profile_mismatch', 'profile_not_configured'].includes(error.message)) {
          if (command === 'submit') throw fail(state, error.message);
          return result(handle, id, item, state, { reason: error.message });
        }
        const temporaryConversation = state === 'conversation_unavailable' &&
          ['conversation_temporarily_inaccessible', 'identity_mismatch'].includes(error.message);
        if (state !== 'service_unavailable' && !temporaryConversation) {
          if (command === 'submit') throw fail(req?.state === 'submission_outcome_uncertain' ? req.state : state, error.message);
          const observation = { state, reason: error.state ? error.message : 'authentication',
            ...(state === 'conversation_unavailable' ? { permanent: error.message === 'conversation_not_found' } : {}) };
          if (req && req.state !== 'failed') { observeState(req, observation); await save(); }
          return result(handle, id, item, state, { ...observation, ...safe });
        }
        item.breaker = recordOutage(item.breaker, Date.now());
        if (req && req.state !== 'failed') observeState(req, { state, reason: error.state ? error.message : 'browser_operation_interrupted' });
        await save();
        if (command === 'submit') throw Object.assign(fail(req?.state === 'submission_outcome_uncertain' ? req.state : state, phase + '_interrupted'), safe);
        if (attempt === attempts - 1 || item.breaker.openUntil > Date.now())
          return result(handle, id, item, state, { ...safe, reason: error.state ? error.message : phase + '_interrupted',
            ...(temporaryConversation ? { permanent: false } : {}), retryAfterMs: retryDelay(item.breaker, Date.now()) });
      } finally {
        if (browser) { try { await browser.disconnect(); } catch {} browser = null; }
        if (browserLock) { browserLock.releaseIfSafe(); browserLock = null; }
        if (accountLock) { accountLock.releaseIfSafe(); accountLock = null; }
      }
      await sleep(Math.min(2000, retryDelay(item.breaker, Date.now())));
    }
  } finally {
    if (accountLock) accountLock.releaseIfSafe();
    if (targetLock) targetLock.releaseIfSafe();
    if (operationLock) operationLock.releaseIfSafe();
  }
}
main().then(value => console.log(JSON.stringify(value))).catch(error => {
  console.error(JSON.stringify({ error: error.operation ? 'browser_operation_interrupted' : error.message, state: error.state || 'failed', ...safeOperationDiagnostic(error), ...(error.hold || {}) }));
  process.exitCode = 1;
});
