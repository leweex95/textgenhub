#!/usr/bin/env node
import { argv } from 'process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { acquireAttemptLock } from './lib/attempt-lock.js';
import { classifyBrowserFailure } from './lib/errors.js';
import { selectChatGPTModel, validateModelSelection } from './lib/model-selection.js';
import { readConversationScope, writeConversationScope, prepareFreshChat, prepareScopedChat, verifyScopedResponse } from './lib/conversation-scope.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getSessionsFilePath() {
  if (process.env.TEXTGENHUB_SESSIONS_FILE) return path.resolve(process.env.TEXTGENHUB_SESSIONS_FILE);
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join('C:\\Users', process.env.USERNAME || 'Default', 'AppData', 'Local');
    return path.join(localAppData, 'textgenhub', 'sessions.json');
  }
  const home = process.env.HOME || '/tmp';
  return path.join(home, '.local', 'share', 'textgenhub', 'sessions.json');
}

function getDefaultUserDataDir() {
  if (process.env.CHATGPT_PROFILE) {
    return process.env.CHATGPT_PROFILE;
  }

  if (process.platform === 'win32') {
    return path.join('C:\\Users', process.env.USERNAME || 'Default', 'AppData', 'Local', 'chromium-chatgpt-sessions');
  }

  return path.join(process.env.HOME || '/tmp', '.config', 'chromium-chatgpt-sessions');
}

function getCentralSessionsDir() {
  if (process.platform === 'win32') {
    return path.join('C:\\Users', process.env.USERNAME || 'Default', 'AppData', 'Local', 'chromium-chatgpt-sessions');
  }

  return path.join(process.env.HOME || '/tmp', '.config', 'chromium-chatgpt-sessions');
}

function loadSessions() {
  const sessionsPath = getSessionsFilePath();
  if (!fs.existsSync(sessionsPath)) {
    // Migration logic: check for local sessions.json in current dir or package root
    const localPaths = [
      path.join(process.cwd(), 'sessions.json'),
      path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'sessions.json')
    ];

    for (const localPath of localPaths) {
      if (fs.existsSync(localPath)) {
        try {
          const sessionsDir = path.dirname(sessionsPath);
          if (!fs.existsSync(sessionsDir)) {
            fs.mkdirSync(sessionsDir, { recursive: true });
          }
          fs.copyFileSync(localPath, sessionsPath);
          // Rename local to avoid confusion
          fs.renameSync(localPath, localPath + '.migrated');
          console.error(`[INFO] Migrated local sessions.json from ${localPath} to ${sessionsPath}`);
          return JSON.parse(fs.readFileSync(sessionsPath, 'utf8'));
        } catch (e) {
          console.error(`[WARNING] Failed to migrate local sessions.json: ${e.message}`);
        }
      }
    }

    const sessionsDir = path.dirname(sessionsPath);
    if (!fs.existsSync(sessionsDir)) {
      fs.mkdirSync(sessionsDir, { recursive: true });
    }
    const now = new Date().toISOString();
    const bootstrap = {
      sessions: [
        {
          index: 0,
          id: 'chatgpt-session-bootstrap',
          debugPort: 9222,
          userDataDir: getCentralSessionsDir(),
          createdAt: now,
          lastUsed: now,
          loginStatus: 'unknown',
          provider: 'chatgpt'
        }
      ],
      default_session: 0,
      metadata: {
        created: now,
        last_updated: now,
        last_active_session_index: 0,
        session_cursor: 0
      }
    };
    fs.writeFileSync(sessionsPath, JSON.stringify(bootstrap, null, 2), 'utf-8');
    return bootstrap;
  }

  return JSON.parse(fs.readFileSync(sessionsPath, 'utf-8'));
}

function saveSessions(data) {
  data.metadata = data.metadata || {};
  data.metadata.last_updated = new Date().toISOString();
  fs.writeFileSync(getSessionsFilePath(), JSON.stringify(data, null, 2), 'utf-8');
}

function getSessionByIndex(data, index) {
  return (data.sessions || []).find((session) => session.index === index);
}

function resolveSessionIndex(data, explicitIndex) {
  const sessions = data.sessions || [];
  if (!sessions.length) {
    return null;
  }

  if (typeof explicitIndex === 'number') {
    return explicitIndex;
  }

  if (data.metadata && typeof data.metadata.last_active_session_index === 'number') {
    return data.metadata.last_active_session_index;
  }

  if (typeof data.default_session === 'number') {
    return data.default_session;
  }

  return [...sessions].sort((a, b) => a.index - b.index)[0].index;
}

function isChatGPTDomain(url) {
  try {
    const urlObj = new URL(url);
    const hostname = urlObj.hostname.toLowerCase();
    return hostname === 'chatgpt.com' || hostname === 'chat.openai.com';
  } catch {
    // Invalid URL, not a ChatGPT domain
    return false;
  }
}

function extractConversationFromUrl(url) {
  try {
    const urlObj = new URL(url);
    // Only extract from ChatGPT domains
    if (!isChatGPTDomain(url)) {
      return null;
    }
    const match = urlObj.pathname.match(/^\/c\/([a-zA-Z0-9\-]+)$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function usage() {
  console.log('Usage: node bin/send-prompt-cli.js [--help|-h] --prompt "Your prompt here" [--json|--html|--format|-f json|html] [--raw|-r] [--debug|-d] [--timeout|-t seconds] [--typing-speed speed] [--session INDEX] [--close|-c]');
  console.log('');
  console.log('Options:');
  console.log('  --help, -h              Show this help message');
  console.log('  --prompt TEXT           The prompt to send to ChatGPT');
  console.log('  --prompt-stdin          Read one UTF-8 prompt from stdin instead of argv');
  console.log('  --json                  Output in JSON format with events (default)');
  console.log('  --html                  Output in HTML format with events');
  console.log('  --format, -f FMT        Output format: json or html');
  console.log('  --raw, -r               Output raw text without any formatting or events');
  console.log('  --debug, -d             Enable debug output');
  console.log('  --timeout, -t SEC       Timeout in seconds (default: 120)');
  console.log('  --max-trials TRIALS     Maximum number of retries on rate limit (default: 10)');
  console.log('  --typing-speed SPEED    Typing speed in seconds per character (default: null for instant paste, > 0 for character-by-character typing)');
  console.log('  --session INDEX         Explicit session index to use (see: poetry run textgenhub sessions list)');
  console.log('  --model LABEL           Exact ChatGPT model picker label');
  console.log('  --effort LABEL          Exact Power level (e.g. High)');
  console.log('  --selection-failure MODE  error (default) or warn');
  console.log('  --close, -c             Close browser session after completion (default: keep open)');
  console.log('  --delete-chat           Use a fresh disposable chat and delete it afterwards (default for prompts)');
  console.log('  --keep-chat             Keep and resume a persistent conversation (explicit opt-out)');
  console.log('  --delete-conversation ID Delete an explicitly identified conversation (no prompt)');
  console.log('');
  console.log('Output Formats:');
  console.log('  Default (no flags): JSON format with connection/response events');
  console.log('  --json:             JSON format with connection/response events');
  console.log('  --html:             HTML format with connection/response events');
  console.log('  --raw:              Plain text output only (no events or formatting)');
  console.log('');
  console.log('Examples:');
  console.log('  node bin/send-prompt-cli.js --prompt "What is AI?"');
  console.log('  node bin/send-prompt-cli.js --prompt "Hello world" --html');
  console.log('  node bin/send-prompt-cli.js --raw --prompt "Complex question"');
  console.log('  node bin/send-prompt-cli.js --prompt "One-time query" --close');
  console.log('  node bin/send-prompt-cli.js --prompt "Quick test" --typing-speed 0.01');
  process.exit(2);
}

function parseArgs() {
  const args = process.argv.slice(2);
  const out = { prompt: null, promptStdin: false, format: 'json', debug: false, timeout: 120, maxTrials: 10, raw: false, closeBrowser: false, typingSpeed: null, sessionIndex: null, deleteChat: null, deleteConversationId: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (['--model', '--effort', '--selection-failure'].includes(a)) {
      const value = args[++i];
      if (!value || value.startsWith('--')) {
        console.error(`Missing value for ${a}`);
        process.exit(2);
      }
      out[({ '--model': 'model', '--effort': 'effort', '--selection-failure': 'selectionFailure' })[a]] = value;
      continue;
    }
    if (a === '--help' || a === '-h') {
      usage();
    }
    if (a === '--prompt-stdin') {
      if (out.promptStdin || out.prompt !== null) {
        console.error('Use exactly one prompt input');
        process.exit(2);
      }
      out.promptStdin = true;
      continue;
    }
    if (a === '--prompt') {
      if (out.promptStdin || out.prompt !== null || i + 1 >= args.length) {
        console.error('Use exactly one prompt input');
        process.exit(2);
      }
      out.prompt = args[i + 1];
      i++;
      continue;
    }
    if (a === '--format' || a === '-f') {
      out.format = args[i + 1];
      i++;
      continue;
    }
    if (a === '--json') {
      out.format = 'json';
      continue;
    }
    if (a === '--html') {
      out.format = 'html';
      continue;
    }
    if (a === '--debug' || a === '-d') {
      out.debug = true;
      continue;
    }
    if (a === '--timeout' || a === '-t') {
      out.timeout = parseInt(args[i + 1]);
      i++;
      continue;
    }
    if (a === '--max-trials') {
      out.maxTrials = parseInt(args[i + 1]);
      i++;
      continue;
    }
    if (a === '--typing-speed') {
      const speedValue = args[i + 1];
      if (speedValue === 'null' || speedValue === 'None' || speedValue === '') {
        out.typingSpeed = null;
      } else {
        out.typingSpeed = parseFloat(speedValue);
      }
      i++;
      continue;
    }
    if (a === '--raw' || a === '-r') {
      out.raw = true;
      continue;
    }
    if (a === '--close' || a === '-c') {
      out.closeBrowser = true;
      continue;
    }
    if (a === '--delete-chat' || a === '--keep-chat') {
      const disposable = a === '--delete-chat';
      if (out.deleteChat !== null && out.deleteChat !== disposable) {
        console.error('Use only one of --delete-chat and --keep-chat');
        process.exit(2);
      }
      out.deleteChat = disposable;
      continue;
    }
    if (a === '--delete-conversation') {
      out.deleteConversationId = args[++i];
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(out.deleteConversationId || '')) {
        console.error('Invalid conversation ID for --delete-conversation');
        process.exit(2);
      }
      continue;
    }
    if (a === '--session') {
      const parsedIndex = parseInt(args[i + 1], 10);
      if (Number.isNaN(parsedIndex)) {
        console.error('Invalid value for --session. Please provide a numeric index.');
        process.exit(2);
      }
      out.sessionIndex = parsedIndex;
      i++;
      continue;
    }
    // No positional prompts allowed - must use --prompt
    console.error(`Unknown argument: ${a}`);
    console.error('Use --prompt to specify the prompt text.');
    usage();
  }
  if (out.promptStdin) {
    if (out.deleteConversationId) {
      console.error('Do not supply a prompt when deleting an identified conversation');
      process.exit(2);
    }
    out.prompt = fs.readFileSync(0, 'utf8');
  }
  return out;
}

(async function main() {
  const { prompt, format, debug, timeout, maxTrials, raw, closeBrowser, typingSpeed, sessionIndex, deleteChat: requestedDeleteChat, deleteConversationId, model, effort, selectionFailure = 'error' } = parseArgs();
  try { validateModelSelection(model, effort, selectionFailure); }
  catch (error) { console.error(error.message); process.exit(2); }
  if ((model != null || effort != null) && !prompt) {
    console.error('Model selection requires a prompt');
    process.exit(2);
  }
  const deleteChat = requestedDeleteChat ?? Boolean(prompt);
  const scopeFile = process.env.TEXTGENHUB_CONVERSATION_SCOPE_FILE;
  if (scopeFile && (!prompt || deleteChat || deleteConversationId || maxTrials !== 1)) {
    console.error('Scoped conversations require a prompt, --keep-chat and --max-trials 1');
    process.exit(2);
  }
  if ((deleteChat && !prompt) || (deleteConversationId && (prompt !== null || deleteChat))) {
    console.error('Use --delete-chat with a prompt, or --delete-conversation ID without a prompt');
    process.exit(2);
  }
  if (!prompt && !closeBrowser && !deleteConversationId) return usage();

  // Validate format
  if (!['json', 'html'].includes(format)) {
    console.error(`Invalid format: ${format}. Must be 'json' or 'html'`);
    process.exit(2);
  }

  const { connectToExistingChrome, launchControlledChromium, ensureLoggedIn, sendPrompt, deleteConversation } = await import('./lib/index.js');

  let browser, page, browserLaunched = false, disposableStarted = false, deletionAttempted = false;
  const priorConversationIds = new Set();
  let stage = 'session';
  let attemptLock;
  try {
    if (!raw && format === 'json') {
      console.log(JSON.stringify({ event: 'connecting', timestamp: new Date().toISOString() }));
    }

    const sessionsData = loadSessions();
    const scope = scopeFile ? readConversationScope(scopeFile) : null;
    if (scope && sessionIndex !== null && sessionIndex !== scope.sessionIndex) {
      throw new Error('Scoped conversation session mismatch');
    }
    const targetSession = resolveSessionIndex(sessionsData, scope?.sessionIndex ?? sessionIndex);
    if (targetSession === null) {
      console.error('No sessions found. Create one with: node src/textgenhub/chatgpt/init_session.js');
      process.exit(1);
    }

    const selectedSession = getSessionByIndex(sessionsData, targetSession);
    if (!selectedSession) {
      console.error(`Session index ${targetSession} not found. Run: poetry run textgenhub sessions list`);
      process.exit(1);
    }

    const debugPort = selectedSession.debugPort || 9222;
    // Serialize all CLI operations against the same browser, including non-deleting requests.
    // ponytail: fail closed on contention; a killed process may leave a stale lock.
    const lockPath = getSessionsFilePath() + '.' + debugPort + '.lock';
    attemptLock = acquireAttemptLock(lockPath);
    process.on('exit', () => attemptLock.releaseIfSafe());
    const browserURL = `http://127.0.0.1:${debugPort}`;
    const userDataDir = selectedSession.userDataDir || getDefaultUserDataDir();

    try {
      ({ browser, page } = await connectToExistingChrome({ browserURL, createPageIfMissing: Boolean(prompt || deleteConversationId),
        deferPage: closeBrowser && !prompt && !deleteConversationId }));
    } catch (connectError) {
      if (connectError.browserConnected) throw connectError;
      if (closeBrowser && !prompt && !deleteConversationId) {
        if (!raw && format === 'json') {
          console.log(JSON.stringify({ event: 'session_already_closed', message: 'No running session found to close', sessionIndex: targetSession }));
        }
        process.exit(0);
      }
      if (!raw && format === 'json') {
        console.log(JSON.stringify({ event: 'launching_chrome', timestamp: new Date().toISOString(), sessionIndex: targetSession }));
      } else if (!raw) {
        console.log(`Chrome session ${targetSession} not running, launching...`);
      }
      ({ browser, page } = await launchControlledChromium({ userDataDir, debugPort, headless: false }));
      browserLaunched = true;
    }

    if (closeBrowser && !prompt && !deleteConversationId) {
      await browser.close();
      if (!raw && format === 'json') {
        console.log(JSON.stringify({ event: 'session_closed', message: 'Browser session closed successfully', sessionIndex: targetSession }));
      } else if (!raw) {
        console.log(`Browser session ${targetSession} closed.`);
      }
      process.exit(0);
    }

    // Reuse the selected browser page without closing unrelated user tabs.
    if (!isChatGPTDomain(page.url())) {
      await page.goto('https://chatgpt.com/', { waitUntil: 'networkidle2' });
    }

    if (!raw && format === 'json') {
      console.log(JSON.stringify({ event: 'connected', timestamp: new Date().toISOString() }));
    }

    // Ensure browser window is visible and positioned at bottom
    try {
      await page.bringToFront();
      await page.setViewport({ width: 1200, height: 800 });

      // Position window at bottom of screen
      await page.evaluate(() => {
        try {
          const screen = window.screen;
          const visibleHeight = 100;
          const y = screen.height - visibleHeight;
          const x = Math.max(0, (screen.width - 1200) / 2);
          window.moveTo(x, y);
        } catch (e) {
          // Ignore positioning errors
        }
      });
    } catch (windowError) {
      // Ignore window positioning errors
    }

    // quick login check
    try {
      await ensureLoggedIn(page);
    } catch (err) {
      if (!raw && format === 'json') {
        console.error(JSON.stringify({ event: 'login_required', message: err.message, timestamp: new Date().toISOString() }));
      } else if (!raw) {
        console.error(`Login required: ${err.message}`);
      }
      // Clean up browser connection on login error
      if (browser && closeBrowser) {
        try {
          await browser.close();
        } catch {
          // Ignore disconnect errors during cleanup
        }
      }
      process.exit(3);
    }

    for (const id of [selectedSession.lastConversationId, extractConversationFromUrl(selectedSession.lastConversationUrl || ''), extractConversationFromUrl(page.url())]) {
      if (id) priorConversationIds.add(id);
    }
    if (deleteConversationId) {
      stage = 'deletion';
      attemptLock.mark('deletion_uncertain');
      await page.goto('https://chatgpt.com/c/' + deleteConversationId, { waitUntil: 'networkidle2' });
      await deleteConversation(page, deleteConversationId);
      const updated = loadSessions();
      const entry = getSessionByIndex(updated, targetSession);
      if (entry && (entry.lastConversationId === deleteConversationId ||
          extractConversationFromUrl(entry.lastConversationUrl || '') === deleteConversationId)) {
        entry.lastConversationId = null;
        entry.lastConversationUrl = null;
        saveSessions(updated);
      }
      attemptLock.mark('finished');
      console.log(JSON.stringify({ event: 'chat_deleted', conversationId: deleteConversationId, response: '' }));
      if (closeBrowser) await browser.close();
      process.exit(0);
    }
    if (deleteChat) {
      stage = 'fresh_chat';
      await prepareFreshChat(page, priorConversationIds);
      disposableStarted = true;
    }

    // Explicit scopes never consult the global last-conversation pointer.
    let scopedConversation = null;
    if (scopeFile) {
      stage = 'fresh_chat';
      scopedConversation = await prepareScopedChat(page, scope, priorConversationIds);
    }

    // Restore last conversation if present AND we didn't just launch the browser.
    // If we just launched the browser, we want a fresh start (new chat).
    if (!scopeFile && !deleteChat && !browserLaunched && selectedSession.lastConversationUrl && typeof selectedSession.lastConversationUrl === 'string') {
      stage = 'fresh_chat';
      const expectedId = extractConversationFromUrl(selectedSession.lastConversationUrl);
      if (!expectedId) throw new Error('Saved ChatGPT conversation URL is invalid');
      if (page.url() !== selectedSession.lastConversationUrl) {
        await page.goto(selectedSession.lastConversationUrl, { waitUntil: 'networkidle2' });
      }
      if (extractConversationFromUrl(page.url()) !== expectedId) throw new Error('Saved ChatGPT conversation could not be restored');
    } else if (!scopeFile && !deleteChat) {
      stage = 'fresh_chat';
      await prepareFreshChat(page, priorConversationIds);
      // If we just launched, ensure we clear any stale conversation state from the session data
      if (browserLaunched) try {
        const updated = loadSessions();
        const sessionToUpdate = getSessionByIndex(updated, targetSession);
        if (sessionToUpdate) {
          sessionToUpdate.lastConversationUrl = null;
          sessionToUpdate.lastConversationId = null;
          saveSessions(updated);
        }
      } catch {
        // ignore
      }
    }

    if (model != null || effort != null) {
      stage = 'selection';
      const result = await selectChatGPTModel(page, { model, effort, failureMode: selectionFailure });
      if (result?.warning) {
        console.error(JSON.stringify({ event: 'model_selection_warning', message: result.warning }));
      }
    }
    if (!raw && format === 'json') {
      console.log(JSON.stringify({ event: 'prompt_sent', prompt, timestamp: new Date().toISOString() }));
    }
    stage = 'generation';
    attemptLock.mark('submission_uncertain');
    const response = await sendPrompt(page, prompt, debug, timeout, (responseLength) => {
      if (!raw && format === 'json') {
        console.log(JSON.stringify({ event: 'response_waiting', responseLength, timestamp: new Date().toISOString() }));
      } else if (!raw) {
        console.log(`Waiting for response to complete... (${responseLength} chars)`);
      }
    }, typingSpeed, maxTrials);
    attemptLock.mark('response_observed');
    if (scopeFile) {
      const conversationId = verifyScopedResponse(page.url(), scopedConversation, priorConversationIds);
      writeConversationScope(scopeFile, { sessionIndex: targetSession, conversationId });
    }

    if (deleteChat) {
      stage = 'deletion';
      const id = extractConversationFromUrl(page.url());
      if (!id || priorConversationIds.has(id)) {
        throw new Error('Disposable conversation ID missing or matches existing conversation; deletion refused');
      }
      deletionAttempted = true;
      attemptLock.mark('deletion_uncertain');
      await deleteConversation(page, id);
      if (!raw) console.log(JSON.stringify({ event: 'chat_deleted', conversationId: id }));
    }

    attemptLock.mark('finished');
    stage = 'completion';
    // Persist conversation URL and session usage.
    try {
      const updated = loadSessions();
      const sessionToUpdate = getSessionByIndex(updated, targetSession);
      if (sessionToUpdate) {
        sessionToUpdate.lastUsed = new Date().toISOString();
        sessionToUpdate.loginStatus = 'logged_in';

        const url = page.url();
        const conversationId = extractConversationFromUrl(url);
        if (scopeFile) {
          // Do not publish a caller-owned conversation as the global resume target.
        } else if (closeBrowser) {
          sessionToUpdate.lastConversationUrl = null;
          sessionToUpdate.lastConversationId = null;
        } else if (!deleteChat && conversationId) {
          sessionToUpdate.lastConversationUrl = url;
          sessionToUpdate.lastConversationId = conversationId;
        }

        updated.metadata = updated.metadata || {};
        updated.metadata.last_active_session_index = targetSession;
        saveSessions(updated);
      }
    } catch {
      // ignore persistence errors
    }

    if (raw) {
      // Raw output - just the response text
      console.log(response);
    } else if (format === 'json') {
      console.log(JSON.stringify({ event: 'response_received', responseLength: response.length, response, timestamp: new Date().toISOString() }));
      // Also output in SimpleProvider expected format
      console.log(JSON.stringify({ response }));
    } else {
      // HTML format - both as formatted HTML and as JSON response
      const htmlContent = `<p>${response.replace(/\n/g, '<br>')}</p>`;
      console.log(htmlContent);
      // Also output in SimpleProvider expected format for extraction
      console.log(JSON.stringify({ response: htmlContent }));
    }

    if (closeBrowser) {
      await browser.close();
    } else {
      if (!raw) {
        console.log(JSON.stringify({ event: 'session_kept_open', message: 'Browser session remains open for future use', timestamp: new Date().toISOString() }));
      }
    }
    process.exit(0);
  } catch (error) {
    // Generation failure can occur after remote submission. Preserve the
    // disposable conversation for reconciliation; deleting it would destroy
    // the evidence needed to determine whether a response was received.
    // Never retry an ambiguous deletion either.
    if (disposableStarted && !deletionAttempted && page && stage !== 'generation') {
      const id = extractConversationFromUrl(page.url());
      if (id && !priorConversationIds.has(id)) {
        try {
          // Cleanup is itself a remote mutation; persist uncertainty first.
          attemptLock.mark('deletion_uncertain');
          await deleteConversation(page, id);
          attemptLock.mark('finished');
        } catch (cleanupError) {
          console.error('Disposable chat cleanup failed: ' + cleanupError.message);
        }
      }
    }
    if (!raw && format === 'json') {
      const failureClass = classifyBrowserFailure(error);
      console.error(JSON.stringify({ event: 'error', stage, failure_class: failureClass,
        ...(error.name === 'ModelSelectionError' ? { selection_reason: error.reason } : {}),
        ...(debug ? { message: error.message, stack: error.stack } : {}) }));
    } else if (!raw) {
      console.error(`Error: ${error.message}`);
    } else {
      // Raw mode - just output the error message
      console.error(error.message);
    }
    // Clean up browser connection on error
    if (browser && closeBrowser) {
      try {
        await browser.close();
      } catch {
        // Ignore disconnect errors during cleanup
      }
    }
    process.exit(1);
  }
})();
