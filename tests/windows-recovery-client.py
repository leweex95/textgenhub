"""Child process used only by the Windows acceptance script."""
import json
import os
import sys
import uuid
from pathlib import Path

from textgenhub.webui.chatgpt import Conversation

action, filename, *args = sys.argv[1:]
file = Path(filename)
if action == "submit-crash":
    url, session = args
    client = Conversation.attach(url, session=int(session))
    data = {"handle": client.handle, "requestId": str(uuid.uuid4()),
            "token": "TGH_RECOVERY_" + uuid.uuid4().hex}
    file.write_text(json.dumps(data), encoding="utf-8")
    client.submit("Reply with exactly this token: " + data["token"], data["requestId"])
    os._exit(73)  # Simulate the caller dying after submission, before retrieval.
else:
    data = json.loads(file.read_text(encoding="utf-8"))
    client = Conversation(data["handle"])
    if action == "wait-crash":
        status = client.wait(data["requestId"], timeout=1800)
        if status["state"] != "completed":
            print(json.dumps(status))
            sys.exit(1)
        os._exit(74)  # Completion is durable even if delivery is interrupted.
    elif action == "retrieve":
        response = client.retrieve(data["requestId"])
        print(json.dumps({"tokenVerified": data["token"] in response,
                          "requestId": data["requestId"]}))
    else:
        raise ValueError("Unknown action")
