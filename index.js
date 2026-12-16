const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const exec = promisify(execFile);

// The session CLI is the canonical ChatGPT browser implementation.
class ChatGPT {
    constructor(config = {}) { this.config = config; }
    async chat(prompt, options = {}) {
        if (typeof prompt !== 'string' || !prompt.trim()) throw new TypeError('prompt must be nonempty');
        const config = { ...this.config, ...options };
        const args = ['--prompt', prompt, '--json', '--timeout', String(config.timeout ?? 120)];
        if (config.session != null) args.push('--session', String(config.session));
        if (config.close) args.push('--close');
        args.push(config.deleteChat === false ? '--keep-chat' : '--delete-chat');
        if (config.typingSpeed != null) args.push('--typing-speed', String(config.typingSpeed));
        if (config.maxTrials != null) args.push('--max-trials', String(config.maxTrials));
        const { stdout } = await exec(process.execPath, [
            path.join(__dirname, 'src/textgenhub/webui/chatgpt/chatgpt_cli.js'), ...args
        ], { maxBuffer: 16 * 1024 * 1024 });
        for (const line of stdout.trim().split(/\r?\n/).reverse()) {
            try {
                const result = JSON.parse(line);
                if (typeof result.response === 'string') return result.response;
            } catch (_) { /* browser diagnostics are not JSON */ }
        }
        throw new Error('ChatGPT CLI did not return a response');
    }
    async deleteChat(conversationId, options = {}) {
        const config = { ...this.config, ...options };
        const args = ['--delete-conversation', conversationId, '--json'];
        if (config.session != null) args.push('--session', String(config.session));
        await exec(process.execPath, [
            path.join(__dirname, 'src/textgenhub/webui/chatgpt/chatgpt_cli.js'), ...args
        ], { maxBuffer: 16 * 1024 * 1024 });
    }
}
module.exports = {
    webui: {
        ChatGPT,
        DeepSeek: require('./src/textgenhub/webui/deepseek/deepseek.js').default,
        Perplexity: require('./src/textgenhub/webui/perplexity/perplexity.js').default,
        Grok: require('./src/textgenhub/webui/grok/grok.js').default
    },
    core: {
        BaseProvider: require('./src/textgenhub/core/base-provider.js').default,
        BrowserManager: require('./src/textgenhub/core/browser-manager.cjs')
    }
};
