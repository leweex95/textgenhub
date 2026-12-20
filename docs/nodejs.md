# Node.js Usage

The v2 JavaScript interface exports browser providers under `webui` and shared infrastructure under `core`. API and local providers are currently Python-only. Flat v1 exports are not supported.

## Quick Start

```javascript
const { ChatGPT, DeepSeek, Perplexity, Grok } = require('textgenhub').webui;
```

## ChatGPT

```javascript
const { ChatGPT } = require('textgenhub').webui;
await new ChatGPT().chat('Explain recursion', {
  model: 'GPT-6 Luna', effort: 'High', selectionFailure: 'error'
});
```

`model` and `effort` use the labels displayed in the ChatGPT picker. Both are optional. `selectionFailure` defaults to `error`, which stops before submission if selection cannot be verified. Set it to `warn` to log a warning and continue with the current UI selection, which may have changed partially.

```javascript
const { ChatGPT } = require('textgenhub').webui;

const chatgpt = new ChatGPT();
chatgpt.chat("What day is it today?", { headless: true })
    .then(response => console.log(response));
```

## Gemini

```javascript
const { Gemini } = require('textgenhub').webui;
const response = await new Gemini({ session: 0, timeout: 120 }).chat('Explain recursion');
```

Gemini reuses the ChatGPT session registry and Chromium profiles. Sign in to Google in the selected profile if prompted. See [persistent Gemini conversations](gemini-conversations.md) for multi-turn use and recovery.

## DeepSeek

```javascript
const { DeepSeek } = require('textgenhub').webui;

const deepseek = new DeepSeek();
deepseek.chat("What day is it today?", { headless: true })
    .then(response => console.log(response));
```

## Perplexity

```javascript
const { Perplexity } = require('textgenhub').webui;

const perplexity = new Perplexity();
perplexity.chat("What day is it today?", { headless: true })
    .then(response => console.log(response));
```

## Grok

```javascript
const { Grok } = require('textgenhub').webui;

const grok = new Grok();
grok.chat("What day is it today?", { headless: true })
    .then(response => console.log(response));
```

### Disposable ChatGPT chats

```javascript
const chatgpt = new ChatGPT();
await chatgpt.chat("Debug prompt", { session: 0 }); // disposable by default
await chatgpt.chat("Continue persistent chat", { session: 0, deleteChat: false });
await chatgpt.deleteChat("01234567-89ab-cdef-0123-456789abcdef", { session: 0 });
```
