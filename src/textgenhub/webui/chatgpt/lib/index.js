import { composerSelectors } from './composer.js';
import { runBrowserOperation } from './browser-operation.js';
import puppeteer from 'puppeteer';
import { NoPageError, LoginRequiredError, SessionInvalidError, ScrapeError, SubmissionUncertainError, ResponseTimeoutError } from './errors.js';
import { globalLogger } from './logger.js';
import { clickPersistentSubmit } from './persistent-submit.js';

const CHATGPT_URL = 'https://chatgpt.com';
const AUTH_API = '/api/auth/session';
const LOGIN_REQUIRED_INDICATORS = ['/auth/login', '/auth/authorize'];

async function positionWindowAtBottom(page) {
  try {
    // Get screen dimensions and position window at bottom with ~100px visible
    const windowMetrics = await page.evaluate(() => {
      const screen = window.screen;
      const currentWidth = window.outerWidth || 1200;
      const currentHeight = window.outerHeight || 800;

      // Position at bottom with ~100px visible
      const visibleHeight = Math.min(120, Math.max(80, screen.height * 0.1)); // 8-12% of screen height
      const y = Math.max(0, screen.height - visibleHeight);
      const x = Math.max(0, Math.min(screen.width - currentWidth, (screen.width - currentWidth) / 2)); // Center horizontally, but keep on screen

      return { x, y, width: currentWidth, height: currentHeight, screenWidth: screen.width, screenHeight: screen.height };
    });

    // Move and resize window
    await page.evaluate(({ x, y, width, height }) => {
      try {
        window.moveTo(x, y);
        window.resizeTo(width, height);
      } catch (e) {
        // Some browsers restrict moveTo/resizeTo, try alternative approaches
        console.log('Window positioning may be restricted by browser');
      }
    }, windowMetrics);
  } catch (error) {
    // Silently ignore positioning errors
  }
}

async function findChatGPTPage(pages, urlMatch = 'chatgpt') {
  for (const page of pages) {
    const url = page.url();
    if (url.includes(urlMatch) || url.includes('chat.openai.com') || url.includes('chatgpt.com')) {
      return page;
    }
  }
  return null;
}

export async function connectToExistingChrome({
  browserURL = 'http://127.0.0.1:9222',
  findUrlMatch = 'chatgpt',
  userDataDir,
  createPageIfMissing = false
} = {}) {
  try {
    const browser = await puppeteer.connect({
      browserURL,
      defaultViewport: null
    });
    globalLogger.connected(browserURL);

    const pages = await browser.pages();
    let page = await findChatGPTPage(pages, findUrlMatch);
    if (!page && createPageIfMissing) {
      // A running browser without a ChatGPT tab is not a failed browser.
      page = pages.find(p => p.url() === 'about:blank' || p.url() === 'chrome://newtab/') || await browser.newPage();
    }

    if (!page) {
      await browser.disconnect();
      globalLogger.error('ChatGPT page not found', { pagesCount: pages.length });
      throw new NoPageError(`ChatGPT page not found among ${pages.length} pages`);
    }

    // Position window at bottom of screen with minimal visibility
    try {
      await positionWindowAtBottom(page);
    } catch (positionError) {
      // Ignore positioning errors for existing connections
    }

    return { browser, page };
  } catch (error) {
    globalLogger.error('Failed to connect to existing Chrome', { error: error.message });
    throw error;
  }
}

export async function launchControlledChromium({
  userDataDir,
  debugPort = 9222,
  disableThrottlingFlags = true,
  headless = false,
  initialUrl = CHATGPT_URL
} = {}) {
  // Use persistent profile directory for session persistence
  const defaultUserDataDir = process.env.CHATGPT_PROFILE ||
    (process.platform === 'win32'
      ? 'C:\\Users\\' + (process.env.USERNAME || 'Default') + '\\AppData\\Local\\chromium-chatgpt-sessions'
      : (process.env.HOME || '/tmp') + '/.config/chromium-chatgpt-sessions'
    );

  const actualUserDataDir = userDataDir || defaultUserDataDir;
  try {
    const args = [
      `--remote-debugging-port=${debugPort}`,
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-ipc-flooding-protection',
      '--disable-hang-monitor',
      '--disable-background-networking',
      '--disable-features=VizDisplayCompositor',
      '--window-size=1200,800',
      '--window-position=100,900'  // Initial position, will be adjusted by JS
    ];

    if (actualUserDataDir) {
      args.push(`--user-data-dir=${actualUserDataDir}`);
    }

    // Find Chrome executable path
    const { execSync } = await import('child_process');
    let chromePath;
    try {
      // Try to find Chrome on Windows
      chromePath = execSync('where chrome').toString().trim().split('\n')[0];
    } catch (e) {
      try {
        // Try common Chrome paths
        const fs = await import('fs');
        const paths = [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          process.env.CHROME_BIN
        ].filter(Boolean);

        for (const path of paths) {
          if (fs.existsSync(path)) {
            chromePath = path;
            break;
          }
        }
      } catch (e2) {
        throw new Error('Chrome executable not found');
      }
    }

    if (!chromePath) {
      throw new Error('Chrome executable not found');
    }

    // Launch Chrome as detached process
    const { spawn } = await import('child_process');
    const chromeProcess = spawn(chromePath, args, {
      detached: true,
      stdio: 'ignore'
    });

    // Disconnect from parent process
    chromeProcess.unref();

    // Wait for Chrome to be ready with retry loop and exponential backoff
    const maxRetries = 10;
    const baseDelay = 500;
    let browser;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      await new Promise(resolve => setTimeout(resolve, baseDelay * (attempt + 1)));

      try {
        // Verify debugging port is accessible
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
        if (!response.ok) throw new Error('Debug port not ready');

        // Try connecting
        browser = await puppeteer.connect({
          browserURL: `http://127.0.0.1:${debugPort}`,
          defaultViewport: null
        });

        globalLogger.launched(actualUserDataDir);
        break; // Success!
      } catch (error) {
        if (attempt === maxRetries - 1) {
          globalLogger.error('Failed to launch controlled Chromium after retries', {
            error: error.message,
            attempts: maxRetries
          });
          throw error;
        }
        // Continue retrying
      }
    }

    const pages = await browser.pages();
    const page = initialUrl === CHATGPT_URL
      ? await findChatGPTPage(pages) || pages.find(p => p.url() === 'about:blank' || p.url() === 'chrome://newtab/') || await browser.newPage()
      : await browser.newPage();
    if (initialUrl === CHATGPT_URL ? !await findChatGPTPage([page]) : true) {
      await page.goto(initialUrl, { waitUntil: initialUrl === CHATGPT_URL ? 'networkidle2' : 'domcontentloaded' });
    }

    // Position window at bottom after navigation
    try {
      await positionWindowAtBottom(page);
    } catch (positionError) {
      // Ignore positioning errors for launched browsers
    }

    return { browser, page };
  } catch (error) {
    globalLogger.error('Failed to launch controlled Chromium', { error: error.message });
    throw error;
  }
}

export async function ensureLoggedIn(page) {
  try {
    const currentUrl = page.url();

    for (const indicator of LOGIN_REQUIRED_INDICATORS) {
      if (currentUrl.includes(indicator)) {
        globalLogger.loginRequired();
        throw new LoginRequiredError('Redirected to login page');
      }
    }

    // Check for the "Thanks for trying ChatGPT" login modal
    const hasLoginModal = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) return false;

      const text = dialog.innerText || dialog.textContent;
      console.log(`[DEBUG] Dialog text: "${text.substring(0, 200)}..."`);
      return text.includes('Thanks for trying ChatGPT') || text.includes('Log in') || text.includes('Sign up');
    });

    if (hasLoginModal) {
      globalLogger.loginRequired();
      throw new LoginRequiredError(
        'Login modal appeared. Your session expired. ' +
        'Please: 1) Go to Chrome window, 2) Click "Log in", 3) Complete Google auth, 4) Refresh page, 5) Return to terminal and re-run test.'
      );
    }

    const composerSelectors = [
      '[contenteditable="true"]#prompt-textarea',
      '[contenteditable="true"][data-testid="composerInput"]',
      '[contenteditable="true"][role="textbox"]',
      'textarea'
    ];
    const chatInputExists = await page.evaluate((selectors) => {
      return selectors.some((selector) => {
        const element = document.querySelector(selector);
        return element && element.getAttribute('aria-hidden') !== 'true';
      });
    }, composerSelectors);

    if (!chatInputExists) {
      globalLogger.debug('Chat composer not found yet; it may still be loading');
    }

    return true;
  } catch (error) {
    if (error instanceof LoginRequiredError) {
      throw error;
    }
    globalLogger.error('Error checking login status', { error: error.message });
    throw error;
  }
}

export async function oneShotLoginFlow(userDataDir) {
  let browser;
  try {
    globalLogger.info('Starting one-shot login flow', { userDataDir });

    browser = await puppeteer.launch({
      headless: false,
      userDataDir,
      args: [
        '--remote-debugging-port=9222',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding'
      ]
    });

    const page = await browser.newPage();
    await page.goto(CHATGPT_URL, { waitUntil: 'networkidle2' });

    globalLogger.info('Opened ChatGPT in browser. Please log in manually.');
    console.log('\n✓ ChatGPT browser window opened.');
    console.log('✓ Please complete the login process manually in the browser.');
    console.log('✓ Once logged in, press Enter here to continue...\n');

    await waitForUserInput();

    const loggedIn = await ensureLoggedIn(page);
    if (loggedIn) {
      globalLogger.info('Login successful, session persisted', { userDataDir });
      console.log('\n✓ Login successful! Session persisted.\n');
    }

    return true;
  } catch (error) {
    globalLogger.error('Login flow failed', { error: error.message });
    throw error;
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

function waitForUserInput() {
  return new Promise((resolve) => {
    process.stdin.once('data', () => {
      resolve();
    });
  });
}

async function getArticleCount(page) {
  return page.evaluate(() => {
    const articles = document.querySelectorAll('article');
    if (articles.length > 0) {
      return articles.length;
    }

    // The current ChatGPT conversation UI renders message headings instead
    // of <article> elements. Count assistant turns to isolate new responses.
    return Array.from(document.querySelectorAll('h4')).filter((heading) =>
      (heading.innerText || heading.textContent || '').trim() === 'ChatGPT said:'
    ).length;
  });
}

export { getArticleCount, prepareComposerAndSubmit };

async function prepareComposerAndSubmit(page, prompt, debug, typingSpeed, beforeSubmit = null, submitMode = 'enter') {

  if (debug) console.log(`[DEBUG] Waiting for composer selectors: ${composerSelectors.join(', ')}`);

  // Ensure page is interactive before proceeding
  try {
    await page.bringToFront();
    await page.waitForFunction(() => document.visibilityState === 'visible', { timeout: 5000 });
  } catch (visibilityError) {
    if (debug) console.log(`[DEBUG] Page visibility check failed: ${visibilityError.message}`);
    // Try to bring to front again
    await page.bringToFront();
  }

  await page.waitForFunction((selectors) => {
    return selectors.some((sel) => document.querySelector(sel));
  }, { timeout: 10000 }, composerSelectors);

  const activeComposerSelector = await page.evaluate((selectors) => {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (el && !(el.offsetParent === null && el.getAttribute('aria-hidden') === 'true')) {
        try {
          el.focus();
        } catch (focusError) {
          // Ignore focus errors and continue trying
        }
        return selector;
      }
    }
    return null;
  }, composerSelectors);

  if (!activeComposerSelector) {
    throw new Error('ChatGPT composer input not found');
  }

  if (debug) console.log(`[DEBUG] Focused composer: ${activeComposerSelector}`);

  // Check for pre-existing content in both textarea and contenteditable div
  const preExisting = await page.evaluate(() => {
    const textarea = document.querySelector('textarea');
    const editableDiv = document.querySelector('[contenteditable="true"]');
    let textareaContent = textarea ? textarea.value : '';
    let divContent = editableDiv ? editableDiv.innerText : '';
    return { textareaContent, divContent };
  });

  const hasTextareaContent = preExisting.textareaContent && preExisting.textareaContent.trim().length > 0;
  const hasDivContent = preExisting.divContent && preExisting.divContent.trim().length > 0;

  if (hasTextareaContent || hasDivContent) {
    if (hasDivContent) {
      console.warn('[WARNING] There was an unsubmitted query in the textbox. Clearing it before typing new prompt.');
    } else if (debug) {
      console.log('[DEBUG] Clearing stale hidden textarea content before typing new prompt.');
    }

    if (debug && hasTextareaContent) console.log(`[DEBUG] Pre-existing textarea content: "${preExisting.textareaContent}"`);
    if (debug && hasDivContent) console.log(`[DEBUG] Pre-existing contenteditable div content: "${preExisting.divContent}"`);

    // Clear textarea
    await page.evaluate(() => {
      const textarea = document.querySelector('textarea');
      if (textarea) {
        textarea.value = '';
        const event = new Event('input', { bubbles: true });
        textarea.dispatchEvent(event);
      }
    });
    // Clear contenteditable div
    await page.evaluate(() => {
      const editableDiv = document.querySelector('[contenteditable="true"]');
      if (editableDiv) {
        editableDiv.innerText = '';
        editableDiv.textContent = '';
        const event = new Event('input', { bubbles: true });
        editableDiv.dispatchEvent(event);
      }
    });
  }

  try {
    await page.focus(activeComposerSelector);
  } catch (focusError) {
    if (debug) console.log(`[DEBUG] Puppeteer focus failed: ${focusError.message}`);
  }

  if (submitMode === 'button') {
    // Use browser input so the editor's state receives the same events as real typing.
    await page.keyboard.down('Control');
    try { await page.keyboard.press('A'); } finally { await page.keyboard.up('Control'); }
    await page.keyboard.sendCharacter(prompt);
  } else {
    await typeWithDelay(page, prompt, activeComposerSelector, typingSpeed);
  }
  if (debug) console.log(`[DEBUG] Typed prompt: ${prompt}`);

  if (submitMode === 'button')
    await runBrowserOperation('submission', () => clickPersistentSubmit(page, beforeSubmit));
  else {
    if (beforeSubmit) await beforeSubmit();
    await page.keyboard.press('Enter');
  }
  if (debug) console.log('[DEBUG] Pressed Enter');

  await new Promise(resolve => setTimeout(resolve, 2000));
  if (debug) console.log('[DEBUG] Waited 2s, starting polling');
}

export async function sendPrompt(page, prompt, debug = false, timeoutSeconds = 120, progressCallback = null, typingSpeed = null, maxTrials = 10) {
  try {
    globalLogger.promptSent(prompt);

    await ensureLoggedIn(page);

    // Get the initial count of articles before sending the prompt
    let initialArticleCount = await getArticleCount(page);
    if (debug) console.log(`[DEBUG] Initial article count: ${initialArticleCount}`);

    // Check if there's a stuck streaming request (stop button instead of submit button)
    const stopButtonExists = await page.evaluate(() => {
      const stopButton = document.querySelector('button[id="composer-submit-button"][aria-label="Stop streaming"]');
      return !!stopButton;
    });

    if (stopButtonExists) {
      // A single-attempt caller must not interfere with a previous in-flight
      // request, or submit while its completion is unconfirmed.
      if (maxTrials === 1) {
        throw new SubmissionUncertainError('Previous browser request is still streaming');
      }
      if (debug) console.log(`[DEBUG] Detected stuck streaming request (stop button present), refreshing page...`);

      // Try to find and click a refresh/new chat button
      const refreshClicked = await page.evaluate(() => {
        // Try multiple selectors for refresh/new chat buttons
        const refreshSelectors = [
          'button[data-testid="new-chat-button"]',
          'button[aria-label*="New chat"]',
          'button[aria-label*="New Chat"]',
          'button[data-testid*="refresh"]',
          'button[aria-label*="Refresh"]',
          'button[aria-label*="Reload"]',
          // Fallback: look for any button containing "new" or "refresh" text
          'button:not([disabled]):not([aria-hidden="true"])'
        ];

        for (const selector of refreshSelectors) {
          try {
            const buttons = document.querySelectorAll(selector);
            for (const button of buttons) {
              const text = (button.textContent || button.innerText || '').toLowerCase();
              const ariaLabel = (button.getAttribute('aria-label') || '').toLowerCase();

              if (text.includes('new') && text.includes('chat') ||
                  ariaLabel.includes('new') && ariaLabel.includes('chat') ||
                  text.includes('refresh') || ariaLabel.includes('refresh') ||
                  text.includes('reload') || ariaLabel.includes('reload')) {
                button.click();
                return true;
              }
            }
          } catch (e) {
            // Continue to next selector
          }
        }

        // Last resort: try to reload the page
        return false;
      });

      if (refreshClicked) {
        if (debug) console.log(`[DEBUG] Clicked refresh/new chat button, waiting for page to reload...`);
        await new Promise(resolve => setTimeout(resolve, 3000)); // Wait for page to reload
      } else {
        if (debug) console.log(`[DEBUG] No refresh button found, reloading page manually...`);
        await page.reload({ waitUntil: 'networkidle2' });
        await new Promise(resolve => setTimeout(resolve, 2000)); // Wait for reload to complete
      }

      // Re-check login status after refresh
      await ensureLoggedIn(page);
    }

    await prepareComposerAndSubmit(page, prompt, debug, typingSpeed);

    let response = null;
    let attempts = 0;
    let trialCount = 0;
    const maxAttempts = timeoutSeconds;
    let deadline = Date.now() + timeoutSeconds * 1000;
    let lastResponseLength = 0;
    let stableCount = 0;
    const maxStableCount = 3; // Quit if response length doesn't change for 3 consecutive polls
    let growingCount = 0;
    const maxGrowingTime = 30; // Allow up to 30 seconds of continuous growth before considering complete

    while (!response && attempts < maxAttempts && Date.now() < deadline) {
      if (debug) console.log(`[DEBUG] Polling attempt ${attempts + 1}/${maxAttempts}`);
      try {
        // Check for rate limit
        const rateLimitInfo = await page.evaluate(() => {
          const errorDiv = document.querySelector('.text-token-text-error');
          const isRateLimited = errorDiv && errorDiv.innerText.includes("You've reached our limit of messages per hour");
          const hasRetryButton = !!document.querySelector('button[data-testid="regenerate-thread-error-button"]');
          return { isRateLimited, hasRetryButton };
        });

        if (rateLimitInfo.isRateLimited) {
          trialCount++;
          globalLogger.rateLimit(trialCount, maxTrials);

          console.error("\n" + "!".repeat(80));
          console.error("!!! RATE LIMIT DETECTED !!!");
          console.error("You've reached ChatGPT's limit of messages per hour.");
          if (trialCount < maxTrials) {
            console.error(`Waiting 5 minutes before retrying... (Trial ${trialCount}/${maxTrials})`);
            console.error("!".repeat(80) + "\n");

            // Wait 5 minutes
            await new Promise(resolve => setTimeout(resolve, 5 * 60 * 1000));

            // Click retry button if it exists
            if (rateLimitInfo.hasRetryButton) {
              if (debug) console.log(`[DEBUG] Clicking retry button...`);
              await page.evaluate(() => {
                const retryButton = document.querySelector('button[data-testid="regenerate-thread-error-button"]');
                if (retryButton) retryButton.click();
              });
            } else {
              if (debug) console.log(`[DEBUG] Rate limit detected but no retry button found. Refreshing page...`);
              await page.reload({ waitUntil: 'networkidle2' });
            }

            // Reset polling counters for the new attempt
            attempts = 0;
            deadline = Date.now() + timeoutSeconds * 1000;
            lastResponseLength = 0;
            stableCount = 0;
            growingCount = 0;
            continue;
          } else {
            console.error(`Max trials (${maxTrials}) reached. Failing...`);
            console.error("!".repeat(80) + "\n");
            throw new SubmissionUncertainError('ChatGPT rate limit reached; no further submission allowed');
          }
        }

        const pulseIndicator = await page.evaluate((initialCount) => {
          const articles = document.querySelectorAll('article');
          const newArticles = Array.from(articles).slice(initialCount);
          if (newArticles.length === 0) {
            return false;
          }
          const lastArticle = newArticles[newArticles.length - 1];
          return !!lastArticle.querySelector('div.result-streaming.pulse.aria-busy');
        }, initialArticleCount);

        // A stalled indicator is not evidence that the remote submission failed.
        // Never reload and resubmit an already-issued prompt. Poll until the
        // bounded timeout; the caller must reconcile an ambiguous invocation.
        if (pulseIndicator && attempts >= 30 && debug) {
          console.log('[DEBUG] Streaming still active; waiting without resubmission');
        }

        if (debug) console.log(`[DEBUG] Calling scrapeResponse...`);
        const currentResponse = await scrapeResponse(page, initialArticleCount, debug);
        if (debug) console.log(`[DEBUG] scrapeResponse returned: ${currentResponse ? 'text' : 'null'}`);

        if (currentResponse) {
          const currentLength = currentResponse.length;
          if (debug) console.log(`[DEBUG] Response length: ${currentLength} (previous: ${lastResponseLength})`);

          // Check if response is still loading (contains thinking/searching indicators at the start)
          const loadingIndicators = [
            'Searching the web',
            'Thinking',
            'Answer now',
            'Generating response',
            'Please wait',
            'Loading'
          ];

          // Response is considered loading if it starts with or contains these indicators
          const isStillLoading = loadingIndicators.some(indicator =>
            currentResponse.trim().startsWith(indicator) ||
            currentResponse.trim().includes('\n' + indicator)
          );

          if (isStillLoading || pulseIndicator) {
            if (debug) console.log(`[DEBUG] Response still loading (contains thinking/searching indicators), continuing to poll`);
            lastResponseLength = currentLength;
            stableCount = 0;
            growingCount = 0;
          } else if (currentLength === lastResponseLength) {
            stableCount++;
            growingCount = 0; // Reset growing count when stable
            if (debug) console.log(`[DEBUG] Response length stable for ${stableCount}/${maxStableCount} polls`);
            if (stableCount >= maxStableCount) {
              if (debug) console.log(`[DEBUG] Response appears complete, cleaning and validating`);
              const cleanedResponse = cleanResponse(currentResponse);
              if (cleanedResponse) {
                // Response is complete and cleaned
                response = cleanedResponse;
                break;
              } else {
                // Response still contains loading indicators, continue polling
                if (debug) console.log(`[DEBUG] Response still contains loading indicators, continuing to poll`);
                stableCount = 0;
              }
            }
          } else if (currentLength > lastResponseLength) {
            // Response is growing
            lastResponseLength = currentLength;
            stableCount = 0;
            growingCount++;

            // If response has been growing for too long, consider it potentially complete
            // This handles very long responses that might be generated slowly
            if (growingCount >= maxGrowingTime) {
              if (debug) console.log(`[DEBUG] Response has been growing for ${growingCount}s, checking if submit button is available`);

              // Check if the submit button is available again (indicating ChatGPT is ready for next input)
              const submitButtonAvailable = await page.evaluate(() => {
                const submitButton = document.querySelector('button[data-testid="send-button"]') ||
                                   document.querySelector('button[aria-label*="Send"]') ||
                                   document.querySelector('button[type="submit"]');
                return !!submitButton && !submitButton.disabled;
              });

              if (submitButtonAvailable) {
                if (debug) console.log(`[DEBUG] Submit button available, response appears complete`);
                const cleanedResponse = cleanResponse(currentResponse);
                if (cleanedResponse) {
                  response = cleanedResponse;
                  break;
                } else {
                  if (debug) console.log(`[DEBUG] Response still contains loading indicators despite button available, continuing to poll`);
                  // Continue polling even if button is available, since response still has loading text
                }
              }
            }

            if (debug) {
              console.log(`[DEBUG] Response is still growing (${growingCount}s)`);
            } else if (progressCallback) {
              progressCallback(currentLength);
            }
          } else {
            // Response got shorter (unlikely but handle it)
            if (debug) console.log(`[DEBUG] Response length decreased, resetting counters`);
            lastResponseLength = currentLength;
            stableCount = 0;
            growingCount = 0;
          }
        } else {
          if (debug) console.log(`[DEBUG] No response yet`);
          stableCount = 0;
          growingCount = 0;
        }
      } catch (error) {
        if (error instanceof SubmissionUncertainError || error instanceof LoginRequiredError || error instanceof SessionInvalidError) throw error;
        if (debug) console.log(`[DEBUG] Scrape error caught: ${error.message}`);
        stableCount = 0;
        growingCount = 0;
        // Response not ready yet
      }
      attempts++;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    if (!response) {
      throw new ResponseTimeoutError();
    }

    globalLogger.responseReceived(response);
    return response;
  } catch (error) {
    if (error instanceof LoginRequiredError || error instanceof SessionInvalidError) {
      throw error;
    }
    globalLogger.error('Failed to send prompt', { error: error.message });
    throw error;
  }
}

async function typeWithDelay(page, text, selector, typingSpeed = null) {
  // If typingSpeed is null or 0 (default), set the value in a single step and fire React-friendly events
  if (typingSpeed === null || typingSpeed === 0) {
    await page.evaluate((textValue, preferredSelector) => {
      const candidateSelectors = [
        preferredSelector,
        '[contenteditable="true"]#prompt-textarea',
        '[contenteditable="true"][data-testid="composerInput"]',
        '[contenteditable="true"][role="textbox"]',
        '[contenteditable="true"]',
        'textarea'
      ].filter(Boolean);

      const findFirst = (selectors) => {
        for (const sel of selectors) {
          if (!sel) continue;
          const el = document.querySelector(sel);
          if (el) {
            return el;
          }
        }
        return null;
      };

      const composerTarget = findFirst(candidateSelectors);
      if (!composerTarget) {
        throw new Error('Unable to locate ChatGPT composer input');
      }

      const textarea = document.querySelector('textarea');

      const setTextareaValue = (el) => {
        if (!el) return;
        const descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
        if (descriptor && descriptor.set) {
          descriptor.set.call(el, textValue);
        } else {
          el.value = textValue;
        }
        el.setAttribute('data-textgenhub-last-paste-length', String(textValue.length));
      };

      const populateContentEditable = (el) => {
        if (!el || el.getAttribute('contenteditable') !== 'true') {
          return false;
        }

        try {
          el.focus();
        } catch (focusError) {
          // Ignore focus errors
        }

        // Clear existing content and rebuild paragraphs to keep ProseMirror happy
        while (el.firstChild) {
          el.removeChild(el.firstChild);
        }

        const doc = el.ownerDocument;
        const paragraphs = textValue.split('\n');
        paragraphs.forEach((line, index) => {
          const p = doc.createElement('p');
          if (line.length > 0) {
            p.appendChild(doc.createTextNode(line));
          } else {
            p.appendChild(doc.createElement('br'));
          }

          const trailingBreak = doc.createElement('br');
          trailingBreak.classList.add('ProseMirror-trailingBreak');
          p.appendChild(trailingBreak);
          p.classList.remove('placeholder');
          el.appendChild(p);
        });

        el.setAttribute('data-textgenhub-last-paste-length', String(textValue.length));
        return true;
      };

      const dispatchEvents = (el) => {
        if (!el) return;
        const reactFriendlyEvent = (eventName, options) => {
          const ctor = eventName === 'input' && typeof InputEvent === 'function' ? InputEvent : Event;
          const event = new ctor(eventName, options);
          el.dispatchEvent(event);
        };

        reactFriendlyEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertFromPaste',
          data: textValue
        });

        reactFriendlyEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertFromPaste',
          data: textValue
        });

        reactFriendlyEvent('change', { bubbles: true });
      };

      const wroteEditable = populateContentEditable(composerTarget);
      if (!wroteEditable && composerTarget.tagName === 'TEXTAREA') {
        setTextareaValue(composerTarget);
      }

      if (textarea && textarea !== composerTarget) {
        setTextareaValue(textarea);
      }

      dispatchEvents(composerTarget);
      if (textarea && textarea !== composerTarget) {
        dispatchEvents(textarea);
      }
    }, text, selector);

    // Give React time to reconcile virtual DOM after programmatic input
    await new Promise(resolve => setTimeout(resolve, 350));
  } else {
    // Use character-by-character typing when typingSpeed > 0
    for (const char of text) {
      if (char === '\n') {
        // Use Shift+Enter for newlines to create line breaks without submitting
        await page.keyboard.down('Shift');
        await page.keyboard.press('Enter');
        await page.keyboard.up('Shift');
      } else {
        // Type regular characters
        await page.type(selector, char);
      }
      // Convert typing speed (seconds per character) to milliseconds
      const baseDelay = typingSpeed * 1000;
      // Apply ±20% randomization around the base delay
      const delay = Math.random() * (baseDelay * 0.2) + (baseDelay * 0.8);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

export async function scrapeResponse(page, initialArticleCount = 0, debug = false) {
  try {
    const result = await page.evaluate((initialCount) => {
      const debug = { articles: [], containers: {}, text: null, error: null };

      try {
        // Get all articles on the page
        const allArticles = document.querySelectorAll('article');
        debug.articles = Array.from(allArticles).map((art, i) => {
          const text = (art.innerText || art.textContent || '').trim();
          return { index: i, text: text.substring(0, 100), length: text.length };
        });

        // Try the specific container
        let container = document.querySelector('div.flex.flex-col.text-sm[class*="thread-xl:pt-header-height"][class*="pb-25"]');
        if (!container) {
          container = document.querySelector('div.flex.flex-col.text-sm[class*="thread-xl:pt-header-height"][class*="pb-25"]');
        }
        if (!container) {
          const divs = document.querySelectorAll('div.flex.flex-col');
          for (const div of divs) {
            if (div.classList.contains('pb-25')) {
              container = div;
              break;
            }
          }
        }

        debug.containers.found = !!container;

        if (!container) {
          // Current ChatGPT pages no longer expose the legacy thread
          // container or <article> message markup. Use accessible turn labels.
          const assistantHeadings = Array.from(document.querySelectorAll('h4')).filter((heading) =>
            (heading.innerText || heading.textContent || '').trim() === 'ChatGPT said:'
          );
          debug.containers.assistantHeadingCount = assistantHeadings.length;
          const newAssistantHeadings = assistantHeadings.slice(initialCount);
          debug.containers.newAssistantHeadingCount = newAssistantHeadings.length;

          if (newAssistantHeadings.length === 0) {
            debug.error = 'No new assistant responses found since prompt was sent';
            return debug;
          }

          const latestHeading = newAssistantHeadings[newAssistantHeadings.length - 1];
          const messageText = latestHeading.parentElement
            ? (latestHeading.parentElement.innerText || latestHeading.parentElement.textContent || '').trim()
            : '';
          const responseText = messageText.replace(/^ChatGPT said:\s*/, '').trim();
          debug.text = responseText;
          debug.valid = responseText.length > 0;
          return debug;
        }

        const articles = container.querySelectorAll('article');
        debug.containers.articlesCount = articles.length;

        if (articles.length === 0) {
          const assistantHeadings = Array.from(document.querySelectorAll('h4')).filter((heading) =>
            (heading.innerText || heading.textContent || '').trim() === 'ChatGPT said:'
          );
          debug.containers.assistantHeadingCount = assistantHeadings.length;
          const newAssistantHeadings = assistantHeadings.slice(initialCount);
          debug.containers.newAssistantHeadingCount = newAssistantHeadings.length;

          if (newAssistantHeadings.length > 0) {
            const latestHeading = newAssistantHeadings[newAssistantHeadings.length - 1];
            const messageText = latestHeading.parentElement
              ? (latestHeading.parentElement.innerText || latestHeading.parentElement.textContent || '').trim()
              : '';
            const responseText = messageText.replace(/^ChatGPT said:\s*/, '').trim();
            debug.text = responseText;
            debug.valid = responseText.length > 0;
            return debug;
          }

          const containerText = (container.innerText || container.textContent || '').trim();
          debug.text = containerText;
          return debug;
        }

        // Only consider articles that appeared after the prompt was sent
        const newArticles = Array.from(articles).slice(initialCount);
        debug.containers.newArticlesCount = newArticles.length;

        if (newArticles.length === 0) {
          debug.error = 'No new articles found since prompt was sent';
          return debug;
        }

        // Get the last new article (the most recent response)
        const lastArticle = newArticles[newArticles.length - 1];

        // Clone the article to avoid modifying the original DOM
        const clonedArticle = lastArticle.cloneNode(true);

        // Remove unwanted elements from the cloned article
        // Remove "Thought for X" elements
        const truncateElements = clonedArticle.querySelectorAll('.truncate');
        truncateElements.forEach(el => el.remove());

        // Remove "Sources" button and other footnote buttons
        const footnoteButtons = clonedArticle.querySelectorAll('button.group\\/footnote, button[aria-label="Sources"]');
        footnoteButtons.forEach(el => el.remove());

        // Remove action buttons (Copy, Good response, Bad response, etc.)
        const actionButtons = clonedArticle.querySelectorAll('button[data-testid="copy-turn-action-button"], button[data-testid="good-response-turn-action-button"], button[data-testid="bad-response-turn-action-button"], button[data-testid="share-turn-action-button"]');
        actionButtons.forEach(el => el.remove());

        // Remove the entire action buttons container
        const actionContainer = clonedArticle.querySelector('div.z-0.flex.min-h-\\[46px\\].justify-start div.touch\\:-me-2.touch\\:-ms-3\\.5.-ms-2\\.5.-me-1.flex.flex-wrap.items-center');
        if (actionContainer) {
          actionContainer.remove();
        }

        // Remove "Is this conversation helpful so far?" feedback element
        const feedbackElements = clonedArticle.querySelectorAll('div.text-token-text-secondary.flex.items-center.justify-center.gap-4.px-4.py-2\\.5.text-sm.whitespace-nowrap');
        feedbackElements.forEach(el => el.remove());

        // Remove code block header labels (e.g., "Code") and copy controls
        const codeLabelCandidates = clonedArticle.querySelectorAll('div');
        codeLabelCandidates.forEach(div => {
          const text = (div.textContent || div.innerText || '').trim();
          if (text === 'Code' && typeof div.className === 'string' && div.className.includes('text-token-text-tertiary')) {
            const header = div.closest('div.grid');
            if (header) {
              header.remove();
            } else {
              div.remove();
            }
          }
        });

        const codeCopyButtons = clonedArticle.querySelectorAll('pre button[aria-label="Copy"]');
        codeCopyButtons.forEach(button => {
          const header = button.closest('div.grid');
          if (header) {
            header.remove();
          } else {
            button.remove();
          }
        });

        // Also remove by text content as fallback
        const allDivs = clonedArticle.querySelectorAll('div');
        allDivs.forEach(div => {
          const text = (div.textContent || div.innerText || '').trim();
          if (text.includes('Is this conversation helpful so far?')) {
            div.remove();
          }
        });

        // Use textContent instead of innerText for better code block handling
        // textContent preserves whitespace better for syntax-highlighted content
        const text = (clonedArticle.textContent || clonedArticle.innerText || '').trim();
        debug.text = text;

        // Don't check for placeholders here - let polling logic handle it
        debug.valid = true;
        return debug;
      } catch (e) {
        debug.error = e.message;
        return debug;
      }
    }, initialArticleCount);

    // Log debug info in Node.js
    if (debug) {
      console.log(`[DEBUG] Total articles on page: ${result.articles.length}`);
      result.articles.forEach(art => {
        console.log(`[DEBUG] Article ${art.index}: "${art.text}..." (${art.length} chars)`);
      });
      console.log(`[DEBUG] Container found: ${result.containers.found}`);
      console.log(`[DEBUG] Articles in container: ${result.containers.articlesCount || 0}`);
      console.log(`[DEBUG] New articles since prompt: ${result.containers.newArticlesCount || 0}`);
      if (result.text) {
        console.log(`[DEBUG] Response text: "${result.text.substring(0, 200)}..." (${result.text.length} chars)`);
      }
      if (result.placeholder) {
        console.log(`[DEBUG] Placeholder detected: "${result.placeholder}"`);
        return null;
      }
      if (result.error) {
        console.log(`[DEBUG] Error: ${result.error}`);
        throw new ScrapeError(result.error);
      }
      if (result.valid) {
        console.log(`[DEBUG] Valid response found`);
        return result.text;
      }

      console.log(`[DEBUG] No valid response`);
    } else {
      // Non-debug mode: just return the text if valid
      if (result.valid) {
        return result.text;
      }
      if (result.placeholder) {
        return null;
      }
      if (result.error) {
        throw new ScrapeError(result.error);
      }
      return null;
    }
  } catch (error) {
    throw new ScrapeError(error.message);
  }
}

function cleanResponse(response) {
  if (!response) return response;

  let cleaned = response.trim();

  // Check for loading indicators that should signal incomplete response
  const loadingIndicators = [
    'Searching the web',
    'Thinking',
    'Answer now',
    'Generating response',
    'Please wait',
    'Loading'
  ];

  // If response starts with or contains loading indicators, it's not ready yet
  for (const indicator of loadingIndicators) {
    if (cleaned.startsWith(indicator) || cleaned.includes('\n' + indicator)) {
      return null; // Signal that response is still loading
    }
  }

  // Remove common ChatGPT prefixes
  const prefixes = [
    /^ChatGPT said:\s*/,
    /^ChatGPT said:\s*\n*/,
    /^ChatGPT said:\s*\n*Thought for \d+s\s*\n*/,
    /^ChatGPT said:\s*\n*Thinking\s*\n*/,
    /^ChatGPT said:\s*\n*Generating response\s*\n*/,
  ];

  for (const prefix of prefixes) {
    cleaned = cleaned.replace(prefix, '');
  }

  // Remove code block headers (language label + "Copy code")
  // Matches patterns like "json\nCopy code\n" or "javascript\nCopy code\n" etc.
  const codeBlockHeaders = [
    /^(?:json|javascript|python|bash|html|css|sql|xml|yaml|markdown|text|plain)\s*\n*Copy code\s*\n*/i,
    /^(?:json|javascript|python|bash|html|css|sql|xml|yaml|markdown|text|plain)\s*\n*/i,
    /^Code\s*\n*/i,
    /^Copy code\s*\n*/i,
  ];

  for (const header of codeBlockHeaders) {
    cleaned = cleaned.replace(header, '');
  }

  // Remove ChatGPT conversational footers
  const footers = [
    /\n+Is this conversation helpful so far\?.*$/i,
    /\n+Is there anything else I can help you with\?.*$/i,
    /\n+Let me know if you need anything else\.?.*$/i,
    /\n+Do you have any other questions\?.*$/i,
    /\n+How can I assist you further\?.*$/i,
    /\n+Is there anything else you'd like to know\?.*$/i,
  ];

  for (const footer of footers) {
    cleaned = cleaned.replace(footer, '');
  }

  // Remove leading/trailing whitespace again
  return cleaned.trim();
}

/** Delete only the exact conversation currently open, via its history item. */
export async function deleteConversation(page, conversationId) {
  const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (!validId.test(conversationId)) throw new Error('Invalid conversation ID');
  const current = new URL(page.url());
  if (!['https://chatgpt.com', 'https://chat.openai.com'].includes(current.origin) ||
      current.pathname !== '/c/' + conversationId) {
    throw new Error('Refusing to delete: active conversation does not match target');
  }

  // A collapsed sidebar or duplicate links (e.g. desktop and mobile layouts)
  // must not cause us to pick an arbitrary conversation.
  const sidebarToggle = await page.evaluateHandle(() => {
    const buttons = [...document.querySelectorAll('button')].filter(b =>
      b.getClientRects().length > 0 &&
      /^(open sidebar|show sidebar)$/i.test((b.getAttribute('aria-label') || b.getAttribute('title') || '').trim()));
    return buttons.length === 1 ? buttons[0] : null;
  });
  const toggle = sidebarToggle.asElement();
  if (toggle) await toggle.click();
  await sidebarToggle.dispose();

  // Match exact URL, including project conversation URLs, then scope the menu
  // to the nearest row containing no other conversation ID.
  const findRow = (id, wantButton) => {
    const visible = el => el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
    const conversation = a => a.origin === location.origin && a.pathname.match(/\/c\/([a-f0-9-]+)\/?$/i)?.[1];
    const selector = 'button[data-testid="history-item-options"], button[aria-haspopup="menu"], [role="button"][aria-haspopup="menu"], button[aria-label="Conversation options"], button[aria-label="Chat options"]';
    const results = new Set();
    for (const link of document.querySelectorAll('a[href]')) {
      if (conversation(link) !== id || !visible(link)) continue;
      for (let row = link, depth = 0; row && depth < 6; row = row.parentElement, depth++) {
        if ([...row.querySelectorAll('a[href]')].some(a => conversation(a) && conversation(a) !== id)) break;
        const buttons = [...row.querySelectorAll(selector)].filter(visible);
        if (row.matches(selector) && visible(row)) buttons.push(row);
        if (buttons.length > 1) break;
        if (buttons.length === 1) {
          results.add(wantButton ? buttons[0] : link);
          break;
        }
      }
    }
    return results.size === 1 ? [...results][0] : null;
  };
  let link;
  try {
    link = await page.waitForFunction(findRow, { timeout: 30000 }, conversationId, false);
  } catch (error) {
    // Diagnostic output contains counts and attributes only, never titles or other chat IDs.
    const details = await page.evaluate(id => {
      const links = [...document.querySelectorAll('a[href]')].filter(a => a.origin === location.origin && a.pathname.match(/\/c\/([a-f0-9-]+)\/?$/i)?.[1] === id);
      return {
        matchingLinks: links.length,
        visibleMatchingLinks: links.filter(a => a.getClientRects().length > 0).length,
        candidates: links.slice(0, 3).map(a => {
          const rows = [];
          for (let row = a, depth = 0; row && depth < 5; row = row.parentElement, depth++) {
            const buttons = [...row.querySelectorAll('button,[role="button"]')];
            rows.push({ tag: row.tagName, buttonCount: buttons.length,
              menuButtons: buttons.filter(b => b.hasAttribute('aria-haspopup') || /options/i.test(b.getAttribute('data-testid') || '')).slice(0, 5).map(b => ({
                tag: b.tagName, hasPopup: b.getAttribute('aria-haspopup'), testId: b.getAttribute('data-testid') === 'history-item-options' ? 'history-item-options' : null,
                hasLabel: b.hasAttribute('aria-label'), visible: b.getClientRects().length > 0
              })) });
          }
          return rows;
        })
      };
    }, conversationId);
    throw new Error('Exact conversation history row not found: ' + JSON.stringify(details), { cause: error });
  }
  await link.asElement().hover();
  const options = await page.waitForFunction(findRow, { timeout: 10000 }, conversationId, true);
  if (new URL(page.url()).pathname !== '/c/' + conversationId) throw new Error('Refusing to open menu: conversation changed');
  await options.asElement().click();

  const deletion = await page.waitForFunction(() => {
    const items = [...document.querySelectorAll('[role="menuitem"]')].filter(el =>
      el.getClientRects().length > 0 && /^(delete|delete chat)$/i.test(el.textContent.trim()));
    return items.length === 1 ? items[0] : null;
  }, { timeout: 10000 });
  await deletion.asElement().click();

  const confirm = await page.waitForFunction(() => {
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
      .filter(el => el.getClientRects().length > 0 && /delete/i.test(el.textContent));
    if (dialogs.length !== 1) return null;
    const buttons = [...dialogs[0].querySelectorAll('button')].filter(b =>
      b.getClientRects().length > 0 && /^(delete|delete chat)$/i.test(b.textContent.trim()));
    return buttons.length === 1 ? buttons[0] : null;
  }, { timeout: 10000 });
  if (new URL(page.url()).pathname !== '/c/' + conversationId) {
    throw new Error('Refusing to confirm deletion: conversation changed');
  }
  await confirm.asElement().click();
  await page.waitForFunction(id =>
    location.pathname !== '/c/' + id &&
    ![...document.querySelectorAll('a[href]')].some(a =>
      a.origin === location.origin && a.pathname.match(/\/c\/([a-f0-9-]+)\/?$/i)?.[1] === id),
  { timeout: 30000 }, conversationId);
}
