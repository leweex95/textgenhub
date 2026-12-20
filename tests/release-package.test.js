const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

describe('release package', function () {
    it('loads all public Node exports', function () {
        const exports = require('..');
        assert.deepEqual(Object.keys(exports).sort(), ['core', 'webui']);
        for (const name of ['ChatGPT', 'Gemini', 'DeepSeek', 'Perplexity', 'Grok']) {
            assert.equal(typeof exports.webui[name], 'function', name);
            assert.equal(typeof new exports.webui[name]().chat, 'function', name);
            assert.equal(exports[name], undefined, name);
        }
        for (const name of ['BaseProvider', 'BrowserManager']) {
            assert.equal(typeof exports.core[name], 'function', name);
            assert.equal(exports[name], undefined, name);
        }
    });
    it('packs the browser entrypoints and nested modules', function () {
        const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        const [pack] = JSON.parse(execFileSync(npm, ['pack', '--dry-run', '--json'], {
            encoding: 'utf8', shell: process.platform === 'win32'
        }));
        const files = new Set(pack.files.map(file => file.path));
        assert(![...files].some(name => name.includes('/node_modules/')), 'nested dependencies must not be packed');
        for (const name of ['index.js', 'src/textgenhub/package.json', 'src/textgenhub/core/browser-manager.cjs',
            'src/textgenhub/webui/gemini/conversation_cli.js', 'src/textgenhub/webui/gemini/conversation.cjs',
            'src/textgenhub/webui/gemini/conversation-dom.js', 'src/textgenhub/webui/gemini/sessions.js',
            'src/textgenhub/webui/chatgpt/lib/provider-lock-owners.js',
            'src/textgenhub/webui/chatgpt/conversation_cli.js', 'src/textgenhub/webui/chatgpt/endurance-browser.js',
            'src/textgenhub/webui/chatgpt/lib/conversation-dom.js', 'src/textgenhub/webui/chatgpt/lib/conversation-health.js', 'src/textgenhub/webui/chatgpt/chatgpt_cli.js', 'src/textgenhub/webui/chatgpt/lib/index.js', 'src/textgenhub/webui/chatgpt/lib/conversation-scope.js',
            'src/textgenhub/webui/deepseek/deepseek.js', 'src/textgenhub/webui/grok/grok.js',
            'src/textgenhub/webui/perplexity/perplexity.js']) assert(files.has(name), name);
    });
});


describe('Grok origin validation', function () {
    it('rejects spoofed URLs and accepts the configured origin', async function () {
        const { Grok } = require('..').webui;
        const provider = new Grok({ logger: { debug() {}, error() {} } });
        provider.isInitialized = true;
        let currentUrl;
        provider.browserManager = {
            isHealthy: async () => true,
            getCurrentUrl: async () => currentUrl,
            waitForElement: async () => true,
        };
        for (const url of ['https://grok.com.attacker.invalid/', 'https://attacker.invalid/grok.com', 'https://chatgpt.com/', 'http://grok.com/']) {
            currentUrl = url;
            assert.equal(await provider.isHealthy(), false, url);
        }
        currentUrl = 'https://grok.com/';
        assert.equal(await provider.isHealthy(), true);
    });
});


describe('DeepSeek short responses', function () {
    it('accepts a one-character assistant answer', async function () {
        const { DeepSeek } = require('..').webui;
        const provider = new DeepSeek({ logger: { debug() {}, info() {}, warn() {} } });
        let count = 0;
        provider.getMessageCount = async () => ++count;
        provider.waitForTypingComplete = async () => {};
        provider.browserManager = { page: {
            $$eval: async (_selector, extract) => extract([
                { textContent: '5', innerHTML: '5', tagName: 'DIV', className: 'ds-message-content' }
            ])
        } };
        assert.equal(await provider.waitForResponse(), '5');
    });
});
