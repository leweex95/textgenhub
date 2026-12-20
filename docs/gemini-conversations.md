# Gemini persistent conversations

Gemini uses the same Chromium session indexes as ChatGPT. Sign in to Google
in the selected profile and enable Gemini conversation history in the account
settings if the account requires it for saved chats. Keep the profile and
TextGenHub registry private.

## Python

```python
from uuid import uuid4
from textgenhub.webui.gemini import Conversation

conversation = Conversation.create(session=0)
handle = conversation.handle  # Persist before submitting.
request_id = str(uuid4())      # Persist before submitting.
conversation.submit("Explain the design", request_id)

# In a later process
conversation = Conversation(handle)
status = conversation.reconcile(request_id)
status = conversation.wait(request_id, timeout=600)
if status["state"] == "completed":
    response = conversation.retrieve(request_id)
```

`Conversation.attach` accepts a Gemini conversation ID or HTTPS URL.
`verify` checks the addressed conversation. `list` and `health` inspect the
local registry. The simple `gemini.ask` and `Gemini.chat` methods create a
new conversation and expose `handle` and `request_id` on errors after creation.

## Node.js

```javascript
const { GeminiConversation } = require('textgenhub').webui;
const { randomUUID } = require('node:crypto');
const conversation = await GeminiConversation.create({ session: 0 });
const requestId = randomUUID();
// Persist conversation.handle and requestId before submitting.
await conversation.submit('Explain the design', requestId);
const status = await conversation.wait(requestId, { timeout: 600 });
if (status.state === 'completed') console.log(await conversation.retrieve(requestId));
```

Reopen with `new GeminiConversation(handle)`. The API also supports
`attach`, `verify`, `status`, `reconcile`, `recoverCreated` and
`confirmUnsubmitted`.

For task-scoped use of `ask` or `Gemini.chat`, set
`TEXTGENHUB_CONVERSATION_SCOPE_FILE` to an absolute, private, initially
nonexistent file. Calls reuse its Gemini handle. Use a distinct file per task
and provider. A pending request blocks further calls after an interruption.
Use Python `recover_scope()` or Node `Gemini.recoverScope()` to reconcile it.
The response is returned and the scope is unlocked for new requests only after
completion is verified. For an unresolved request, retain the file and inspect
the recorded handle and request ID with the persistent API.

## Recovery

Each request ID can be submitted only once per conversation. A detached
worker holds the browser lock while observing generation and saves the verified
terminal response. Polling reads the durable state and reconnects after a
worker interruption. Responses are matched against the saved conversation
history and prompt digest. Ambiguous histories remain uncertain.

The worker holds the shared profile lock for up to one hour. Set
`TEXTGENHUB_GEMINI_WORKER_TIMEOUT_SECONDS` to a value from 1 to 86400 to
change that limit. A caller's wait timeout leaves the worker running.
Set `TEXTGENHUB_GEMINI_STABLE_SECONDS` to an integer from 1 to 300 to
configure the worker's terminal response stability interval. The default is 3.

If the first submission lost its acknowledgement before the new conversation
ID was recorded, locate the exact conversation in Gemini and call
`conversation.recover_created(request_id, original_prompt, conversation_url)`.
The original digest and unique first user turn must match. This operation
never submits a prompt. Do not retry an uncertain request under a new ID.

The default registry is `gemini-conversations.json` beside `sessions.json`.
Set `TEXTGENHUB_GEMINI_CONVERSATIONS` to an absolute private path to use a
different registry. The registry contains response text. The optional
`TEXTGENHUB_SESSIONS_FILE` selects a separate Gemini session registry for
isolated qualification. ChatGPT uses the standard registry. Never point
different registries at the same browser profile because their locks differ.

## Qualification

Run `python scripts/prepare_gemini_qualification.py` on Windows to open a
separate Chrome profile for interactive sign-in. Set
`TEXTGENHUB_SESSIONS_FILE` and `TEXTGENHUB_GEMINI_CONVERSATIONS` to the
isolated sessions and conversation registry paths and run
`python scripts/live_gemini_conversation.py --session 0`. The test creates a
real multi-turn conversation, checks replay refusal and interrupts its own
synthetic worker to verify recovery. Use `--skip-recovery` to omit the
interruption. Preserve the printed handle if it is interrupted.

The shared endurance runner also supports Gemini. Use two distinct disposable
conversations in a dedicated authenticated profile. Browser interruption closes
the entire selected browser, so authorize it only for that dedicated profile.

```powershell
poetry run python -m textgenhub.endurance --provider gemini --session 0 `
  --url $firstGeminiUrl --url $secondGeminiUrl --checkpoint $checkpoint `
  --supervise --interrupt-browser --dedicated-profile-confirmed
```

Resume with the same provider, checkpoint, and clean source commit. The
eight-hour acceptance criteria and observation limitations are described in
[multi-conversation endurance](multi-conversation-endurance.md). A short live
qualification does not establish an overnight endurance result.


## Browser tab cleanup

TextGenHub closes its Gemini tabs after a verified completion. Tabs for
unfinished requests remain available for recovery and are reused when possible.
Unrelated tabs are left alone. To clean up retained managed tabs, call
`Conversation.cleanup_tabs(session=0)`. For tabs created by older versions,
`Conversation.cleanup_tabs(session=0, include_legacy=True)` also closes tabs
matching registered completed conversations with a terminal live response.
This can close manually opened copies of those conversations, so use it only
when that is intended.
