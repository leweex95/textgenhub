const { execFile } = require('node:child_process');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const script = path.join(__dirname, 'conversation_cli.js');

class ConversationError extends Error {
  constructor(state, message, handle, requestId) {
    super(message);
    this.state = state;
    this.handle = handle;
    this.requestId = requestId;
  }
}
function run(args, input = '') {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        try {
          if (error) {
            const detail = JSON.parse(stderr.trim().split(/\r?\n/).at(-1));
            return reject(new ConversationError(detail.state || 'failed', detail.error || 'Gemini operation failed'));
          }
          resolve(JSON.parse(stdout.trim().split(/\r?\n/).at(-1)));
        } catch {
          reject(new ConversationError(args[0] === 'submit' ? 'submission_outcome_uncertain' : 'service_unavailable',
            'Gemini operation interrupted; reconcile before retrying'));
        }
      });
    child.stdin.on('error', () => {});
    child.stdin.end(input, 'utf8');
  });
}
class Conversation {
  constructor(handle) {
    if (typeof handle !== 'string' || !handle) throw new TypeError('handle is required');
    this.handle = handle;
  }
  static async create({ session } = {}) {
    const data = await run(['create', ...(session == null ? [] : ['--session', String(session)])]);
    const conversation = new Conversation(data.handle);
    conversation.session = data.session;
    return conversation;
  }
  static async attach(id, { session } = {}) {
    const data = await run(['attach', '--id', id, ...(session == null ? [] : ['--session', String(session)])]);
    return new Conversation(data.handle);
  }
  static list() { return run(['list']); }
  static health() { return run(['health']); }
  static clearRestriction(session, { providerAvailable = false } = {}) {
    if (!providerAvailable) throw new TypeError('Confirm provider availability before clearing a restriction');
    return run(['restriction-clear', '--session', String(session), '--confirm-provider-available']);
  }
  verify() { return run(['verify', '--handle', this.handle]); }
  disconnect() { return run(['disconnect', '--handle', this.handle]); }
  submit(prompt, id) { return run(['submit', '--handle', this.handle, '--request-id', id], prompt); }
  status(id, { stableSeconds = 10, stallSeconds = 120 } = {}) {
    return run(['status', '--handle', this.handle, '--request-id', id,
      '--stable-ms', String(Math.floor(stableSeconds * 1000)), '--stall-ms', String(Math.floor(stallSeconds * 1000))]);
  }
  reconcile(id, options) { return this.status(id, options); }
  recoverCreated(id, prompt, remoteId) {
    return run(['recover-created', '--handle', this.handle, '--request-id', id, '--id', remoteId], prompt);
  }
  confirmUnsubmitted(prompt, id) {
    return run(['confirm-unsubmitted', '--handle', this.handle, '--request-id', id], prompt)
      .then(result => result.confirmedUnsubmitted === true);
  }
  async retrieve(id) {
    const result = await run(['retrieve', '--handle', this.handle, '--request-id', id]);
    if (typeof result.response !== 'string') throw new ConversationError(result.state, 'Response unavailable', this.handle, id);
    return result.response;
  }
  async wait(id, { timeout = 86400, pollInterval = 5, ...monitoring } = {}) {
    if (!(timeout > 0 && pollInterval > 0)) throw new TypeError('Invalid wait duration');
    const deadline = Date.now() + timeout * 1000;
    let result;
    do {
      result = await this.status(id, monitoring);
      if (!['submitted', 'generating', 'submission_outcome_uncertain', 'service_unavailable'].includes(result.state)) return result;
      if (['history_changed', 'duplicate_user_turn', 'conversation_identity_unknown'].includes(result.reason)) return result;
      await new Promise(resolve => setTimeout(resolve, Math.min(pollInterval * 1000, Math.max(0, deadline - Date.now()))));
    } while (Date.now() < deadline);
    return { ...result, timedOut: true };
  }
}
async function ask(prompt, { session, timeout = 120 } = {}) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new TypeError('prompt must be nonempty');
  if (session != null && (!Number.isSafeInteger(session) || session < 0)) throw new TypeError('Invalid session');
  if (!Number.isFinite(timeout) || timeout <= 0) throw new TypeError('Invalid timeout');
  const scopeFile = process.env.TEXTGENHUB_CONVERSATION_SCOPE_FILE;
  let scope, guard;
  if (scopeFile) {
    guard = await lockScope(scopeFile);
    try {
      if (fs.existsSync(scopeFile)) {
        scope = readScope(scopeFile);
        if (session != null && session !== scope.sessionIndex)
          throw new TypeError('Invalid or conflicting Gemini conversation scope');
        if (scope.pendingRequestId)
          throw new ConversationError('submission_outcome_uncertain', 'Reconcile the pending scoped request first',
            scope.handle, scope.pendingRequestId);
        await verifyScope(scope);
      }
    } catch (error) { guard.releaseIfSafe(); throw error; }
  }
  let conversation;
  const id = randomUUID();
  try {
    conversation = scope ? new Conversation(scope.handle) : await Conversation.create({ session });
    if (scopeFile) {
      scope = { provider: 'gemini', handle: conversation.handle,
        sessionIndex: scope?.sessionIndex ?? conversation.session, pendingRequestId: id };
      writeScope(scopeFile, scope);
    }
    await conversation.submit(prompt, id);
    const status = await conversation.wait(id, { timeout });
    if (status.state !== 'completed') throw new ConversationError(status.state, 'Gemini response unavailable');
    const response = await conversation.retrieve(id);
    if (scopeFile) { delete scope.pendingRequestId; writeScope(scopeFile, scope); }
    return response;
  } catch (error) {
    if (conversation) error.handle = conversation.handle;
    error.requestId = id;
    throw error;
  } finally { guard?.releaseIfSafe(); }
}
async function lockScope(file) {
  if (!path.isAbsolute(file)) throw new TypeError('Scope path must be absolute');
  const { acquireAttemptLock, inspectAttemptLock, reconcileAttemptLock } =
    await import('../chatgpt/lib/attempt-lock.js');
  const lockFile = file + '.lock';
  try { return acquireAttemptLock(lockFile); }
  catch (error) {
    if (!fs.existsSync(lockFile) || !inspectAttemptLock(lockFile).recovery_permitted) throw error;
    reconcileAttemptLock(lockFile);
    return acquireAttemptLock(lockFile);
  }
}
function readScope(file) {
  const scope = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (scope?.provider !== 'gemini' || typeof scope.handle !== 'string' || !scope.handle ||
      !Number.isSafeInteger(scope.sessionIndex) || scope.sessionIndex < 0 ||
      (scope.pendingRequestId != null && typeof scope.pendingRequestId !== 'string'))
    throw new TypeError('Invalid Gemini conversation scope');
  return scope;
}
async function verifyScope(scope) {
  const registry = await Conversation.list();
  const item = registry.conversations.find(entry => entry.handle === scope.handle);
  if (!item || item.session !== scope.sessionIndex) throw new TypeError('Invalid Gemini scope handle or session');
}
async function recoverScope() {
  const file = process.env.TEXTGENHUB_CONVERSATION_SCOPE_FILE;
  if (!file) throw new TypeError('Conversation scope file is required');
  const guard = await lockScope(file);
  try {
    const scope = readScope(file);
    await verifyScope(scope);
    if (!scope.pendingRequestId) return { state: 'idle' };
    const conversation = new Conversation(scope.handle);
    const status = await conversation.reconcile(scope.pendingRequestId);
    if (status.state !== 'completed') return status;
    const response = await conversation.retrieve(scope.pendingRequestId);
    delete scope.pendingRequestId;
    writeScope(file, scope);
    return { ...status, response };
  } finally { guard.releaseIfSafe(); }
}
function writeScope(file, scope) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(scope), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}
module.exports = { Conversation, ConversationError, ask, recoverScope };
