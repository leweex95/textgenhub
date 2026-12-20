// Only fixed labels cross the diagnostic boundary. Never include browser messages or content.
const operations = new Set(['browser_lock', 'browser_connection', 'profile_verification', 'conversation_navigation',
  'dom_snapshot', 'composer_preparation', 'submission']);
const kinds = new Set(['Error', 'TypeError', 'TimeoutError', 'ProtocolError', 'TargetCloseError', 'NavigationError']);
const reasons = new Map([
  ['Conversation changed before submission', 'conversation_changed'],
  ['Composer prompt mismatch', 'composer_mismatch'],
  ['ChatGPT composer input not found', 'composer_missing'],
  ['Unable to locate ChatGPT composer input', 'composer_missing'],
  ['Enabled Send control not found', 'send_control_missing'],
  ['Browser session is busy or has a stale lock', 'lock_busy']
]);
export function safeOperationDiagnostic(error) {
  return { operation: operations.has(error?.operation) ? error.operation : 'unknown',
    errorKind: kinds.has(error?.errorKind) ? error.errorKind : kinds.has(error?.name) ? error.name : 'Error',
    reason: [...reasons.values()].includes(error?.reason) ? error.reason : reasons.get(error?.message) || 'unspecified' };
}
export async function runBrowserOperation(operation, action) {
  try { return await action(); }
  catch (error) {
    if (error && typeof error === 'object') {
      if (!operations.has(error.operation)) error.operation = operation;
      throw error;
    }
    throw Object.assign(new Error('Browser operation interrupted'), { operation });
  }
}
