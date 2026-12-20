#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tabId, managedPages, closeObsolete, closeLegacy } from './managed-tabs.js';
import { sessionsPath, selectSession } from './sessions.js';
import { geminiId, geminiHome, readGeminiDom } from './conversation-dom.js';
import { acquireAttemptLock, inspectAttemptLock, reconcileAttemptLock, reconcilePersistentLock,
  reconcileRegisteredPersistentLock } from '../chatgpt/lib/attempt-lock.js';
import { accountIdentity, restrictionFor, recordRestriction } from '../chatgpt/lib/account-restrictions.js';
import { registeredBrowserOwners } from '../chatgpt/lib/provider-lock-owners.js';
import { registrySummary } from '../chatgpt/lib/conversation-health.js';
import { prepareRequest, transition, turnBaseline, baselineEnd, submissionObserved, requestHydrated,
  inspectTurns, applyObservation, digest, renderedPromptDigest, duration } from './request-lifecycle.js';

const sessionFile = sessionsPath();
const registryFile = process.env.TEXTGENHUB_GEMINI_CONVERSATIONS || path.join(path.dirname(sessionFile), 'gemini-conversations.json');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fail = (state, reason) => Object.assign(new Error(reason), { state });
const key = value => createHash('sha256').update(value).digest('hex');
function read() {
  try { return JSON.parse(fs.readFileSync(registryFile, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return { conversations: {} }; throw error; }
}
function write(data) {
  const tmp = registryFile + '.' + process.pid + '.tmp';
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, registryFile);
}
async function lock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + 120000;
  while (true) {
    try { return acquireAttemptLock(file); }
    catch (error) {
      if (!fs.existsSync(file)) throw error;
      const evidence = inspectAttemptLock(file);
      if (evidence.state === 'remote_outcome_uncertain')
        throw fail('submission_outcome_uncertain', 'unregistered_browser_outcome');
      if (evidence.recovery_permitted) { try { reconcileAttemptLock(file); } catch {} }
      if (Date.now() >= deadline) throw fail('service_unavailable', 'operation_lock_busy');
      await sleep(100);
    }
  }
}
async function transaction(fn) {
  const guard = await lock(registryFile + '.lock');
  try { return fn(read()); } finally { guard.releaseIfSafe(); }
}
function lookup(registry, handle) {
  if (!handle || !Object.hasOwn(registry.conversations, handle)) throw fail('conversation_unavailable', 'unknown_handle');
  return registry.conversations[handle];
}
function workerOwnsBrowser(item, request) {
  if (!request.workerPid || !request.lockOwner) return false;
  try {
    const session = selectSession(JSON.parse(fs.readFileSync(sessionFile, 'utf8')), item.session);
    const file = sessionFile + '.' + session.debugPort + '.lock';
    const evidence = inspectAttemptLock(file);
    if (evidence.state !== 'owner_active_or_unknown' ||
        !['submission_uncertain', 'response_observed'].includes(evidence.phase)) return false;
    const last = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1));
    return last.owner === request.lockOwner && last.pid === request.workerPid;
  } catch { return false; }
}
async function connect(session) {
  const { default: puppeteer } = await import('puppeteer');
  try { return await puppeteer.connect({ browserURL: 'http://127.0.0.1:' + session.debugPort, defaultViewport: null }); }
  catch {
    const { launchControlledChromium } = await import('../chatgpt/lib/index.js');
    const { browser, page } = await launchControlledChromium({
      userDataDir: session.userDataDir, debugPort: session.debugPort, initialUrl: 'https://gemini.google.com/app'
    });
    // The launcher created this tab for us.
    await page.close().catch(() => {});
    return browser;
  }
}
async function verifyProfile(browser, session) {
  const page = await browser.newPage();
  try {
    await page.goto('chrome://version/', { waitUntil: 'domcontentloaded', timeout: 10000 });
    const profile = await page.$eval('#profile_path', el => el.textContent.trim());
    const normalize = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
    if (normalize(path.dirname(profile)) !== normalize(session.userDataDir)) throw fail('service_unavailable', 'profile_mismatch');
  } finally { await page.close().catch(() => {}); }
}
async function snapshot(page, id) {
  const dom = await page.evaluate(readGeminiDom);
  if (id ? geminiId(dom.url) !== id : !geminiHome(dom.url))
    throw fail('conversation_unavailable', 'identity_mismatch');
  return dom;
}
async function stableBaseline(page, id) {
  let previous;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const dom = await snapshot(page, id);
    if (dom.problem && dom.problem !== 'failed') throw fail(dom.problem, 'service_condition');
    if (dom.generating) throw fail('submission_outcome_uncertain', 'previous_generation_active');
    const signature = JSON.stringify(turnBaseline(dom));
    const last = dom.turns.at(-1);
    // Gemini can render the assistant before the user-query text hydrates.
    // Empty historical turns cannot safely identify a transcript.
    const hydrated = dom.turns.every(turn => !!turn.text.trim());
    if (hydrated && (!last && !id || (last?.role === 'assistant' && last.finished && last.text)) && signature === previous) return dom;
    previous = signature;
    await sleep(1000);
  }
  throw fail('submission_outcome_uncertain', 'transcript_not_stable');
}
async function openPage(browser, id, savedUrl, reusable = []) {
  if (id) {
    const existing = reusable.find(({ page }) => geminiId(page.url()) === id)?.page;
    if (existing) {
      try {
        await existing.waitForSelector('user-query', { timeout: 10000 });
        await snapshot(existing, id);
        return { page: existing, owned: true };
      } catch { /* Reopen the addressed conversation in a separate tab. */ }
    }
  }
  const page = await browser.newPage();
  try {
    const url = id && geminiId(savedUrl) === id && savedUrl.startsWith('https://')
      ? savedUrl : 'https://gemini.google.com/app' + (id ? '/' + id : '');
    let loaded = false;
    for (let attempt = 0; attempt < (id ? 3 : 1); attempt++) {
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      if (response?.status() >= 500) throw fail('service_unavailable', 'service_error');
      if ([404, 410].includes(response?.status())) throw fail('conversation_unavailable', 'conversation_not_found');
      if (!id) { loaded = true; break; }
      try {
        await page.waitForSelector('user-query', { timeout: 15000 });
        const dom = await page.evaluate(readGeminiDom);
        if (dom.problem && dom.problem !== 'failed') throw fail(dom.problem, 'service_condition');
        if (geminiId(dom.url) === id && dom.turns.some(t => t.role === 'user' && t.text)) {
          loaded = true; break;
        }
      } catch (error) {
        if (['authentication_required', 'usage_limit_reached'].includes(error.state)) throw error;
      }
      if (attempt < 2) await sleep(2000);
    }
    if (!loaded) throw fail('service_unavailable', 'conversation_not_loaded');
    try { await page.waitForSelector('div.ql-editor[contenteditable="true"][role="textbox"]', { visible: true, timeout: 30000 }); }
    catch { throw fail('authentication_required', 'composer_unavailable'); }
    // Dismiss optional consent when presented, leaving sign-in to the operator.
    await page.evaluate(() => {
      const dialog = [...document.querySelectorAll('mat-dialog-container, [role="dialog"]')]
        .find(el => el.getClientRects().length && el.querySelector('button.sign-in-button'));
      const reject = dialog && [...dialog.querySelectorAll('button')]
        .find(b => /^(reject all|az összes elutasítása)$/i.test(b.innerText.trim()));
      reject?.click();
    });
    await sleep(1000);
    const dom = await snapshot(page, id);
    if (dom.problem && dom.problem !== 'failed') throw fail(dom.problem, 'service_condition');
    return { page, owned: true };
  } catch (error) { await page.close().catch(() => {}); throw error; }
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  const opts = Object.fromEntries(args.flatMap((arg, i) => arg.startsWith('--') ? [[arg.slice(2), args[i + 1]]] : []));
  if (command === 'cleanup') {
    const session = selectSession(JSON.parse(fs.readFileSync(sessionFile, 'utf8')), Number(opts.session ?? 0));
    const portLock = sessionFile + '.' + session.debugPort + '.lock';
    let state = await transaction(r => r);
    if (fs.existsSync(portLock)) {
      const owners = Object.values(state.conversations).flatMap(c => Object.values(c.requests).map(q => q.lockOwner).filter(Boolean));
      reconcileRegisteredPersistentLock(portLock, [...owners, ...registeredBrowserOwners(sessionFile)]);
    }
    const guard = await lock(portLock);
    let browser;
    try {
      browser = await connect(session);
      await verifyProfile(browser, session);
      state = await transaction(r => r);
      const closed = await closeObsolete(browser, state.managedTabs || {}, state.conversations, session.index);
      if (Object.hasOwn(opts, 'include-legacy'))
        closed.push(...await closeLegacy(browser, state.managedTabs || {}, state.conversations, session.index, readGeminiDom));
      if (closed.length) await transaction(r => { for (const id of closed) delete r.managedTabs?.[id]; write(r); });
      return { closed: new Set(closed).size };
    } finally {
      if (browser) await browser.disconnect().catch(() => {});
      guard.releaseIfSafe();
    }
  }
  if (command === 'restriction-clear') {
    if (!Object.hasOwn(opts, 'confirm-provider-available')) throw fail('failed', 'confirmation_required');
    const session = selectSession(JSON.parse(fs.readFileSync(sessionFile, 'utf8')), Number(opts.session ?? 0));
    const browserLock = await lock(sessionFile + '.' + session.debugPort + '.lock');
    let browser, page;
    try {
      browser = await connect(session); await verifyProfile(browser, session);
      ({ page } = await openPage(browser, null));
      await transaction(r => {
        if (r.accountRestrictions) delete r.accountRestrictions[accountIdentity(session)];
        write(r);
      });
      return { cleared: true };
    } finally {
      if (page) await page.close().catch(() => {});
      if (browser) await browser.disconnect().catch(() => {});
      browserLock.releaseIfSafe();
    }
  }
  if (command === 'list' || command === 'health')
    return transaction(r => registrySummary(r, command === 'health'));
  if (command === 'create' || command === 'attach') {
    const defaultSession = fs.existsSync(sessionFile)
      ? (() => { const data = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
        return data.metadata?.last_active_session_index ?? data.default_session ?? data.sessions?.[0]?.index ?? 0; })() : 0;
    const session = Number(opts.session ?? defaultSession);
    if (!Number.isSafeInteger(session) || session < 0) throw fail('failed', 'invalid_session');
    const id = command === 'attach' ? geminiId(opts.url || opts.id) : null;
    if (command === 'attach' && !id) throw fail('failed', 'invalid_gemini_id');
    return transaction(r => {
      const existing = id && Object.values(r.conversations).find(c => c.conversationId === id);
      if (existing) {
        if (existing.session !== session) throw fail('failed', 'conversation_session_conflict');
        return { handle: existing.handle, conversationId: id, session: existing.session };
      }
      const handle = randomUUID();
      r.conversations[handle] = { handle, session, conversationId: id, connected: true,
        conversationUrl: command === 'attach' && (opts.url || opts.id)?.startsWith('https://') ? opts.url || opts.id : null,
        requests: {} };
      write(r);
      return { handle, conversationId: id, session };
    });
  }
  if (!['submit', 'status', 'retrieve', 'verify', 'confirm-unsubmitted', 'recover-created', 'disconnect'].includes(command))
    throw fail('failed', 'unknown_command');
  const handle = opts.handle;
  const initial = await transaction(r => lookup(r, handle));
  if (command === 'submit') {
    const id = opts['request-id'];
    if (typeof id !== 'string' || !id.trim() || ['__proto__', 'constructor', 'prototype'].includes(id))
      throw fail('failed', 'invalid_request_id');
    const previous = Object.hasOwn(initial.requests, id) ? initial.requests[id] : null;
    if (previous) throw fail(previous.state === 'submission_outcome_uncertain' ? previous.state : 'failed', 'request_already_exists');
    if (Object.values(initial.requests).some(q => !['completed', 'failed'].includes(q.state)))
      throw fail('submission_outcome_uncertain', 'conversation_has_outstanding_request');
  }
  // The submit worker owns the browser while generation is in progress.
  // Pollers can observe its durable acknowledgement without taking its lock.
  if (['status', 'retrieve'].includes(command)) {
    const pending = initial.requests[opts['request-id']];
    if (['submitted', 'generating'].includes(pending?.state) && workerOwnsBrowser(initial, pending)) {
        const idleMs = Math.max(0, Date.now() - (pending.lastChangeAt || pending.updatedAt));
        return { handle, requestId: opts['request-id'], conversationId: initial.conversationId, state: 'generating',
          idleMs, stalled: idleMs >= duration(opts['stall-ms'], 120000) };
    }
  }
  const guard = await lock(registryFile + '.conversation.' + key(initial.conversationId || handle) + '.lock');
  let browser, page, browserLock, session, owned = false, keepPage = false;
  try {
    const item = await transaction(r => lookup(r, handle));
    const save = () => transaction(r => {
      if (item.conversationId && Object.values(r.conversations).some(c => c.handle !== handle && c.conversationId === item.conversationId))
        throw fail('submission_outcome_uncertain', 'conversation_identity_conflict');
      r.conversations[handle] = item; write(r);
    });
    if (command === 'disconnect') { item.connected = false; await save(); return { handle, disconnected: true }; }
    const id = opts['request-id'];
    let req = id && Object.hasOwn(item.requests, id) ? item.requests[id] : null;
    if (command === 'submit') {
      if (!id) throw fail('failed', 'request_id_required');
      if (req) throw fail(req.state === 'submission_outcome_uncertain' ? req.state : 'failed', 'request_already_exists');
    } else if (['status', 'retrieve'].includes(command)) {
      if (!req) throw fail('failed', 'request_not_found');
      if (req.state === 'prepared') { transition(req, 'failed'); await save(); }
      if (req.state === 'completed' && req.completionEvidence === 'terminal_turn')
        return { handle, requestId: id, conversationId: item.conversationId, state: 'completed',
          ...(command === 'retrieve' ? { response: req.response } : {}) };
      if (req.state === 'failed') return { handle, requestId: id, state: 'failed' };
      if (!item.conversationId) return { handle, requestId: id, state: 'submission_outcome_uncertain', reason: 'conversation_identity_unknown' };
    }
    session = selectSession(JSON.parse(fs.readFileSync(sessionFile, 'utf8')), item.session);
    if (command === 'submit') {
      const restriction = await transaction(r => restrictionFor(r, accountIdentity(session)));
      if (restriction) throw fail(restriction.state, 'account_restriction');
    }
    const portLock = sessionFile + '.' + session.debugPort + '.lock';
    if (req?.lockOwner && fs.existsSync(portLock)) { try { reconcilePersistentLock(portLock, req.lockOwner); } catch {} }
    if (fs.existsSync(portLock)) {
      const owners = await transaction(r => Object.values(r.conversations).flatMap(c =>
        Object.values(c.requests).map(q => q.lockOwner).filter(Boolean)));
      reconcileRegisteredPersistentLock(portLock, [...owners, ...registeredBrowserOwners(sessionFile)]);
    }
    browserLock = await lock(portLock);
    browser = await connect(session);
    await verifyProfile(browser, session);
    // Browser lock is held here, including while a submission is generating.
    const tabState = await transaction(r => ({ tabs: r.managedTabs || {}, conversations: r.conversations }));
    const closed = await closeObsolete(browser, tabState.tabs, tabState.conversations, item.session);
    if (closed.length) await transaction(r => { for (const id of closed) delete r.managedTabs?.[id]; write(r); });
    const reusable = command === 'submit' ? [] : (await managedPages(browser, tabState.tabs))
      .filter(tab => tab.handle === handle);
    const recoverId = command === 'recover-created' ? geminiId(opts.id || opts.url) : null;
    if (command === 'recover-created' && (item.conversationId || !recoverId || !req ||
        req.state !== 'submission_outcome_uncertain' || req.baseline?.length !== 0))
      throw fail('submission_outcome_uncertain', 'creation_recovery_denied');
    const addressedId = recoverId || item.conversationId;
    if (!addressedId && command !== 'submit') throw fail('submission_outcome_uncertain', 'conversation_identity_unknown');
    // Never type into an existing tab, which may contain a user's draft.
    ({ page, owned } = await openPage(browser, addressedId, item.conversationUrl, reusable));
    if (owned) {
      const target = await tabId(page);
      await transaction(r => {
        r.managedTabs ||= {};
        r.managedTabs[target] = { handle, session: item.session };
        write(r);
      });
    }
    if (command === 'verify') {
      const visibleConversationIds = Object.hasOwn(opts, 'include-visible')
        ? [...new Set((await browser.pages()).map(p => geminiId(p.url())).filter(Boolean))] : undefined;
      return { handle, conversationId: addressedId, verified: true, visibleConversationIds };
    }
    if (command === 'recover-created') {
      const prompt = fs.readFileSync(0, 'utf8');
      const dom = await stableBaselineForRecovery(page, recoverId);
      if (digest(prompt) !== req.promptHash || dom.turns[0]?.role !== 'user' ||
          ![req.promptHash, req.renderedPromptHash].includes(digest(dom.turns[0].text)) ||
          dom.turns.filter(t => t.role === 'user').length !== 1)
        throw fail('submission_outcome_uncertain', 'creation_turn_unverified');
      item.conversationId = recoverId; item.conversationUrl = page.url(); req.conversationId = recoverId;
      transition(req, 'submitted'); await save();
      return { handle, requestId: id, conversationId: recoverId, state: 'submitted' };
    }
    if (command === 'confirm-unsubmitted') {
      const prompt = fs.readFileSync(0, 'utf8');
      if (!id || !prompt.trim()) throw fail('failed', 'request_and_prompt_required');
      const dom = await stableBaseline(page, addressedId);
      return { confirmedUnsubmitted: !req && !dom.turns.some(t => t.role === 'user' &&
        [digest(prompt), renderedPromptDigest(prompt)].includes(digest(t.text))) };
    }
    if (command === 'submit') {
      const workerSeconds = Number(process.env.TEXTGENHUB_GEMINI_WORKER_TIMEOUT_SECONDS ?? 3600);
      if (!Number.isSafeInteger(workerSeconds) || workerSeconds < 1 || workerSeconds > 86400)
        throw fail('failed', 'invalid_worker_timeout');
      const stableSeconds = Number(process.env.TEXTGENHUB_GEMINI_STABLE_SECONDS ?? 3);
      if (!Number.isSafeInteger(stableSeconds) || stableSeconds < 1 || stableSeconds > 300)
        throw fail('failed', 'invalid_stability_interval');
      const prompt = fs.readFileSync(0, 'utf8');
      if (!prompt.trim()) throw fail('failed', 'prompt_required');
      const before = await stableBaseline(page, addressedId);
      req = prepareRequest(item, id, prompt, turnBaseline(before));
      req.lockOwner = browserLock.owner;
      await save();
      const editor = await page.$('div.ql-editor[contenteditable="true"][role="textbox"]');
      if (!editor || (await editor.evaluate(el => el.innerText)).trim()) throw fail('failed', 'composer_not_empty');
      await editor.click();
      const cdp = await page.createCDPSession();
      try { await cdp.send('Input.insertText', { text: prompt }); } finally { await cdp.detach(); }
      const entered = await editor.evaluate(el => el.innerText);
      if (digest(entered) !== digest(prompt)) throw fail('failed', 'prompt_entry_unverified');
      const current = await snapshot(page, addressedId);
      if ((current.problem && current.problem !== 'failed') || current.generating ||
          baselineEnd(req, current.turns) !== current.turns.length)
        throw fail('submission_outcome_uncertain', 'history_changed_before_submit');
      transition(req, 'submission_outcome_uncertain'); await save();
      browserLock.mark('submission_uncertain');
      // Gemini can stop generation when the tab closes. Leave it available for
      // observation even if this process loses its acknowledgement.
      keepPage = true;
      await page.keyboard.press('Enter');
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        const remoteId = geminiId(page.url());
        if (remoteId && (!addressedId || remoteId === addressedId)) {
          const dom = await snapshot(page, remoteId);
          if (submissionObserved(req, dom.problem === 'failed' ? { ...dom, problem: null } : dom)) {
            item.conversationId = remoteId; item.conversationUrl = page.url(); req.conversationId = remoteId;
            req.workerPid = process.pid;
            transition(req, 'submitted'); await save();
            if (process.send && process.connected) {
              await new Promise(resolve => process.send({ result: { handle, requestId: id,
                conversationId: remoteId, state: 'submitted' } }, resolve));
            }
            // Gemini may discard an unfinished conversation when its tab is
            // closed by another provider sharing this browser. Retain the
            // browser lock until a terminal turn is durably observed.
            const finishDeadline = Date.now() + workerSeconds * 1000;
            while (Date.now() < finishDeadline) {
              const previousHash = req.lastHash;
              const observation = inspectTurns(req, await snapshot(page, remoteId), Date.now(), stableSeconds * 1000);
              if (observation.state === 'completed') {
                applyObservation(req, observation); await save();
                browserLock.mark('response_observed'); browserLock.mark('finished');
                keepPage = false;
                break;
              }
              if (['authentication_required', 'usage_limit_reached'].includes(observation.state)) {
                await transaction(r => { recordRestriction(r, accountIdentity(session), observation.state); write(r); });
                break;
              }
              if (observation.state === 'failed') { applyObservation(req, observation); await save(); break; }
              if (['history_changed', 'duplicate_user_turn'].includes(observation.reason)) break;
              if (observation.state === 'generating' && (req.state !== 'generating' || req.lastHash !== previousHash)) {
                applyObservation(req, observation); await save();
              }
              await sleep(500);
            }
            if (req.state !== 'completed') browserLock.mark('finished');
            return { handle, requestId: id, conversationId: remoteId, state: 'submitted' };
          }
        } else if (addressedId && geminiId(page.url()) !== addressedId)
          throw fail('submission_outcome_uncertain', 'identity_changed');
        await sleep(500);
      }
      throw fail('submission_outcome_uncertain', 'user_turn_unverified');
    }
    const deadline = Date.now() + 45000;
    let dom;
    do {
      dom = await snapshot(page, addressedId);
      if (dom.problem || requestHydrated(req, dom.turns)) break;
      const end = baselineEnd(req, dom.turns);
      if (end >= 0 && dom.turns.slice(end).filter(t => t.role === 'user').length > 1) break;
      await sleep(500);
    } while (Date.now() < deadline);
    const observation = inspectTurns(req, dom, Date.now(), duration(opts['stable-ms'], 10000), duration(opts['stall-ms'], 120000));
    if (observation.state === 'service_unavailable') throw fail('service_unavailable', observation.reason);
    applyObservation(req, observation);
    await save();
    keepPage = observation.state !== 'completed';
    return { handle, requestId: id, conversationId: addressedId, ...observation,
      ...(command === 'retrieve' && observation.state === 'completed' ? { response: req.response } : {}) };
  } catch (error) {
    if (session && ['authentication_required', 'usage_limit_reached'].includes(error.state)) {
      await transaction(r => { recordRestriction(r, accountIdentity(session), error.state); write(r); });
    }
    throw error;
  } finally {
    if (page && owned && !keepPage) {
      const target = await tabId(page).catch(() => null);
      await page.close().then(async () => {
        if (target) await transaction(r => { delete r.managedTabs?.[target]; write(r); });
      }).catch(() => {});
    }
    if (browser) await browser.disconnect().catch(() => {});
    browserLock?.releaseIfSafe(); guard.releaseIfSafe();
  }
}
async function stableBaselineForRecovery(page, id) {
  const deadline = Date.now() + 30000;
  do {
    const dom = await snapshot(page, id);
    if (dom.problem) throw fail(dom.problem, 'service_condition');
    if (dom.turns.length) return dom;
    await sleep(500);
  } while (Date.now() < deadline);
  throw fail('submission_outcome_uncertain', 'transcript_unavailable');
}
// Keep the verified browser tab and its lock alive after acknowledging submit.
// The worker never submits again and can be reconciled after a crash.
if (process.argv[2] === 'submit' && !process.send) {
  const child = fork(fileURLToPath(import.meta.url), process.argv.slice(2), {
    detached: true, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore', 'ipc']
  });
  let answered = false;
  child.on('message', message => {
    answered = true;
    if (message.result) console.log(JSON.stringify(message.result));
    else { console.error(JSON.stringify(message.error)); process.exitCode = 1; }
    child.disconnect(); child.unref();
  });
  child.on('error', () => { if (!answered) { answered = true; process.exitCode = 1; } });
  child.on('exit', code => {
    if (!answered) {
      console.error(JSON.stringify({ state: 'submission_outcome_uncertain', error: 'submit_worker_interrupted' }));
      process.exitCode = code || 1;
    }
  });
  process.stdin.pipe(child.stdin);
  child.stdin.on('error', () => {});
} else {
  main().then(result => { if (!process.send) console.log(JSON.stringify(result)); }).catch(error => {
    const detail = { state: error.state || 'service_unavailable', error: error.message };
    if (process.send && process.connected) process.send({ error: detail });
    else console.error(JSON.stringify(detail));
    process.exitCode = 1;
  });
}
