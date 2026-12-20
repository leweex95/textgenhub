import puppeteer from 'puppeteer';
import fs from 'node:fs';
import path from 'node:path';
import { acquireQualificationLock } from './lib/qualification-browser-lock.js';

// Qualification only. The caller must confirm that this is a dedicated profile.
async function closeDedicatedBrowser() {
  const file = process.env.TEXTGENHUB_SESSIONS_FILE ? path.resolve(process.env.TEXTGENHUB_SESSIONS_FILE) : process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE, 'AppData', 'Local'), 'textgenhub', 'sessions.json')
    : path.join(process.env.HOME || '/tmp', '.local/share/textgenhub/sessions.json');
  const index = Number(process.argv[2]);
  const session = JSON.parse(fs.readFileSync(file, 'utf8')).sessions.find(s => s.index === index);
  if (!session?.userDataDir) throw new Error('Configured profile required');
  const port = session.debugPort || 9222;
  const registry = process.env.TEXTGENHUB_CONVERSATIONS || path.join(path.dirname(file), 'conversations.json');
  const lock = await acquireQualificationLock(file + '.' + port + '.lock', registry, { sessionFile: file });
  let browser, diagnostic;
  try {
    browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:' + port });
    diagnostic = await browser.newPage();
    await diagnostic.goto('chrome://version/', { waitUntil: 'domcontentloaded', timeout: 10000 });
    const profile = await diagnostic.$eval('#profile_path', e => e.textContent.trim());
    const normalize = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
    if (normalize(path.dirname(profile)) !== normalize(session.userDataDir)) throw new Error('Profile mismatch');
    await diagnostic.close(); diagnostic = null;
    await browser.close(); browser = null;
  } finally {
    if (diagnostic) await diagnostic.close().catch(() => {});
    if (browser) await browser.disconnect().catch(() => {});
    lock.releaseIfSafe();
  }
}
closeDedicatedBrowser().catch(error => {
  const reason = error.message === 'browser_lock_busy_or_unowned' ? 'browser_lock_busy_or_unowned' : 'browser_interruption_failed';
  console.error(JSON.stringify({ state: 'interruption_failed', reason })); process.exitCode = 1;
});
