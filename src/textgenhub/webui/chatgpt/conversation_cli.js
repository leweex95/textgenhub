#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { composerSelectors, readComposerText } from './lib/composer.js';
import { runBrowserOperation, safeOperationDiagnostic } from './lib/browser-operation.js';
import { readConversationDom } from './lib/conversation-dom.js';
import { stableSnapshot, snapshotWithBaseline } from './lib/snapshot-stability.js';
import { globalLogger } from './lib/logger.js';
import { registeredBrowserOwners } from './lib/provider-lock-owners.js';
import { diagnostic, registrySummary } from './lib/conversation-health.js';
import { acquireAttemptLock, inspectAttemptLock, reconcileAttemptLock, reconcilePersistentLock, reconcileRegisteredPersistentLock } from './lib/attempt-lock.js';
import { connectToExistingChrome, launchControlledChromium, ensureLoggedIn, prepareComposerAndSubmit, scrapeResponse } from './lib/index.js';
import { conversationIdFrom, createHandle, attachHandle, assertIdentity } from './lib/conversation-store.js';
import { prepareRequest, transition, inspectTurns, historyEvidence, historyBaseline, anchoredSnapshot, baselineForRequest, classifyProblem, recordOutage, retryDelay, duration, applyObservation, observeState, matchesObservedPrompt } from './lib/request-lifecycle.js';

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
      if (!fs.existsSync(file)) throw error;
      const evidence = inspectAttemptLock(file);
      if (recover && evidence.state === 'remote_outcome_uncertain') await recover();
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
async function snapshot(page) {
  return runBrowserOperation('dom_snapshot', () => page.evaluate(readConversationDom));
}
function result(handle, requestId, item, state, extra = {}) {
  // Keep the original T1 status spelling for existing callers.
  return { handle, requestId, conversationId: item.conversationId, state,
    status: state === 'completed' ? 'complete' : state, ...extra };
}
function fail(state, reason) {
  return Object.assign(new Error(reason), { state });
}
async function openPage(browser, item, fresh) {
  let page;
  if (item.conversationId) {
    page = (await browser.pages()).find(p => conversationIdFrom(p.url()) === item.conversationId);
    if (!page) {
      page = await browser.newPage();
      const response = await page.goto('https://chatgpt.com/c/' + item.conversationId, { waitUntil: 'domcontentloaded', timeout: 30000 });
      if (response?.status() >= 500) throw fail('service_unavailable', 'service_error');
      if (response?.status() === 404 || response?.status() === 410) throw fail('conversation_unavailable', 'conversation_not_found');
    }
    await ensureLoggedIn(page);
    if (conversationIdFrom(page.url()) !== item.conversationId) throw fail('conversation_unavailable', 'identity_mismatch');
    await page.waitForSelector('main [data-message-author-role], main [data-conversation-role]', { timeout: 15000 });
  } else {
    if (!fresh) throw fail('submission_outcome_uncertain', 'conversation_identity_unknown');
    page = await browser.newPage();
    await page.goto('https://chatgpt.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await ensureLoggedIn(page);
    if (page.url() !== 'https://chatgpt.com/') throw fail('conversation_unavailable', 'fresh_page_unverified');
  }
  return page;
}
function migrate(req) {
  if (req.state) return req;
  req.state = ({ complete: 'completed', submitted: 'submitted', uncertain: 'submission_outcome_uncertain' })[req.status] || 'submission_outcome_uncertain';
  return req;
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  const options = Object.fromEntries(args.reduce((acc, arg, i) => { if (arg.startsWith('--')) acc.push([arg.slice(2), args[i + 1]]); return acc; }, []));
  let operationLock, browserLock, browser;
  try {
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
      if (req.state === 'completed' && typeof req.response === 'string')
        return command === 'retrieve' ? { ...result(handle, id, item, 'completed'), response: req.response } : result(handle, id, item, 'completed');
      if (req.state === 'failed') return result(handle, id, item, 'failed');
      if (!item.conversationId || (req.conversationId && req.conversationId !== item.conversationId))
        return result(handle, id, item, 'submission_outcome_uncertain', { reason: 'conversation_identity_unknown' });
    }
    const session = getSession(item.session);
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
      try {
        browserLock = await runBrowserOperation('browser_lock', () => takeLock(lockPath, 120000, async () => {
          // A different conversation may own an interrupted submission on this port.
          // Only the exact persisted owner can authorize archiving its dead lock.
          const owners = await transaction(r => Object.values(r.conversations).flatMap(c =>
            Object.values(c.requests || {}).map(q => q.lockOwner).filter(Boolean)));
          reconcileRegisteredPersistentLock(lockPath, [...owners, ...registeredBrowserOwners(sessionsPath)]);
        }));
        ({ browser } = await runBrowserOperation('browser_connection', () => connected(session)));
        await runBrowserOperation('profile_verification', () => verifyProfile(browser, session));
        const page = await runBrowserOperation('conversation_navigation', () => openPage(browser, item, command === 'submit' && !item.conversationId));
        if (command === 'submit') {
          const prompt = fs.readFileSync(0, 'utf8');
          if (!prompt.trim()) throw fail('failed', 'Prompt is required');
          const before = await stableSnapshot(() => snapshot(page), { requireTurns: !!item.conversationId });
          if (before.problem) throw fail(before.problem, 'service_condition');
          if (before.generating) throw fail('submission_outcome_uncertain', 'previous_generation_active');
          if (item.conversationId) assertIdentity(item, conversationIdFrom(page.url()));
          const evidence = historyEvidence(Object.values(item.requests));
          const selected = anchoredSnapshot(before, evidence);
          if (!selected) throw fail('service_unavailable', 'history_anchor_unverified');
          req = prepareRequest(item, id, prompt, historyBaseline(selected, evidence));
          req.baselineEvidence = evidence;
          req.anchoredHistory = true;
          req.lockOwner = browserLock.owner;
          await save();
          await runBrowserOperation('composer_preparation', () => prepareComposerAndSubmit(page, prompt, false, null, async () => {
            if (item.conversationId) assertIdentity(item, conversationIdFrom(page.url()));
            else if (page.url() !== 'https://chatgpt.com/') throw new Error('Fresh conversation changed');
            const current = await snapshot(page);
            if (current.generating || current.problem || JSON.stringify(baselineForRequest(req, current)) !== JSON.stringify(req.baseline))
              throw new Error('Conversation changed before submission');
            const composer = await page.evaluate(readComposerText, composerSelectors);
            if (!matchesObservedPrompt(req, composer)) throw new Error('Composer prompt mismatch');
            // Persist uncertainty immediately before the only action that can submit.
            transition(req, 'submission_outcome_uncertain');
            await save();
            browserLock.mark('submission_uncertain');
          }, 'button'));
          if (!item.conversationId) {
            await page.waitForFunction(() => /^https:\/\/(chatgpt\.com|chat\.openai\.com)\/c\/[a-f0-9-]+/i.test(location.href),
              { timeout: 30000 });
          }
          const afterId = conversationIdFrom(page.url());
          if (!afterId || (item.conversationId && afterId !== item.conversationId))
            throw fail('submission_outcome_uncertain', 'conversation_identity_unknown');
          item.conversationId = afterId;
          item.conversationUrl = 'https://chatgpt.com/c/' + afterId;
          req.conversationId = afterId;
          // Persist the remote identity before checking the rendered turn so
          // reconciliation can recover a lost acknowledgement after a restart.
          await save();
          const deadline = Date.now() + 15000;
          let verified = false;
          do {
            const observation = inspectTurns(req, await snapshot(page));
            if (['generating', 'completed'].includes(observation.state)) {
              verified = true;
              break;
            }
            await sleep(500);
          } while (Date.now() < deadline);
          if (!verified) throw fail('submission_outcome_uncertain', 'turn_not_verified');
          transition(req, 'submitted');
          await save();
          diagnostic('submitted', { handle: item.handle, requestId: id });
          browserLock.mark('finished');
          return result(handle, id, item, 'submitted');
        }
        // T1 records have no prompt hash. Only already-complete T1 records
        // may use the legacy scraper, and only on their exact conversation.
        if (!req.promptHash) {
          if (req.state !== 'completed') return result(handle, id, item, 'submission_outcome_uncertain', { reason: 'legacy_request_unverifiable' });
          const response = await scrapeResponse(page, req.initialCount, false);
          if (!response) throw fail('service_unavailable', 'legacy_response_missing');
          req.response = response; await save();
          return command === 'retrieve' ? { ...result(handle, id, item, 'completed'), response } : result(handle, id, item, 'completed');
        }
        if (conversationIdFrom(page.url()) !== item.conversationId)
          throw fail('conversation_unavailable', 'identity_mismatch');
        const observation = inspectTurns(req, await snapshotWithBaseline(() => snapshot(page), req.baseline, { hash: s => baselineForRequest(req, s) }), Date.now(), duration(options['stable-ms'], 10000),
          duration(options['stall-ms'], 120000));
        if (observation.state === 'service_unavailable') throw fail('service_unavailable', 'malformed_or_unavailable_service');
        if (observation.state === 'conversation_unavailable') throw fail('conversation_unavailable', 'conversation_temporarily_inaccessible');
        applyObservation(req, observation);
        if (observation.state === 'completed') diagnostic('completed', { handle: item.handle, requestId: id });
        if (observation.state === 'completed') {
          delete item.breaker;
          await save();
          return command === 'retrieve' ? { ...result(handle, id, item, 'completed'), response: req.response } : result(handle, id, item, 'completed');
        }
        delete item.breaker;
        await save();
        if (command === 'retrieve') return result(handle, id, item, observation.state, { ...observation, ready: false });
        return result(handle, id, item, observation.state, observation);
      } catch (error) {
        const state = error.state || classifyProblem(error);
        const safe = safeOperationDiagnostic(error);
        diagnostic('operation_error', { state, operation: safe.operation, errorKind: safe.errorKind });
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
          if (req) { observeState(req, observation); await save(); }
          return result(handle, id, item, state, { ...observation, ...safe });
        }
        item.breaker = recordOutage(item.breaker, Date.now());
        if (req) observeState(req, { state, reason: error.state ? error.message : 'browser_operation_interrupted' });
        await save();
        if (command === 'submit') throw Object.assign(fail(req?.state === 'submission_outcome_uncertain' ? req.state : state, 'browser_operation_interrupted'), safe);
        if (attempt === attempts - 1 || item.breaker.openUntil > Date.now())
          return result(handle, id, item, state, { ...safe, reason: error.state ? error.message : 'browser_operation_interrupted',
            ...(temporaryConversation ? { permanent: false } : {}), retryAfterMs: retryDelay(item.breaker, Date.now()) });
      } finally {
        if (browser) { try { await browser.disconnect(); } catch {} browser = null; }
        if (browserLock) { browserLock.releaseIfSafe(); browserLock = null; }
      }
      await sleep(Math.min(2000, retryDelay(item.breaker, Date.now())));
    }
  } finally { if (operationLock) operationLock.releaseIfSafe(); }
}
main().then(value => console.log(JSON.stringify(value))).catch(error => {
  console.error(JSON.stringify({ error: error.operation ? 'browser_operation_interrupted' : error.message, state: error.state || 'failed', ...safeOperationDiagnostic(error) }));
  process.exitCode = 1;
});
