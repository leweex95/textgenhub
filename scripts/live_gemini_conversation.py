"""Opt-in live qualification using a saved Gemini browser profile.

Creates a real conversation. Keep the handle if a submission is interrupted.
"""
import argparse
import json
import re
from pathlib import Path
import subprocess
import uuid

from textgenhub.webui.gemini import Conversation, ConversationError


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--session", type=int, default=0)
    parser.add_argument("--exercise-recovery", dest="exercise_recovery", action="store_true", default=True)
    parser.add_argument("--skip-recovery", dest="exercise_recovery", action="store_false")
    parser.add_argument("--long-prompt", action="store_true", help="Also test a synthetic multiline development prompt")
    parser.add_argument("--resume-handle")
    parser.add_argument("--completed-request-id", action="append", default=[])
    args = parser.parse_args()
    if args.resume_handle and not 1 <= len(args.completed_request_id) <= 3:
        parser.error("Resuming requires up to three completed request IDs in order")
    conversation = (Conversation(args.resume_handle, session=args.session) if args.resume_handle
                    else Conversation.create(session=args.session))
    print("Handle", conversation.handle, flush=True)
    turns = [
        ("Reply with exactly the word ORCHID.", "ORCHID"),
        ("What exact word did I ask you to reply with? Reply with that word only.", "ORCHID"),
        ("Return one Markdown code block with the language tag orchestrator-response-v1. "
         "Its only line must be {\"schema_version\":\"1.0\"}.",
         '```orchestrator-response-v1\n{"schema_version":"1.0"}\n```'),
    ]
    def check_response(index, response):
        response = response.strip()
        if index < 2:
            assert response == turns[index][1]
        else:
            # Gemini can omit an unrecognized language label in its rendered UI.
            match = re.fullmatch(r"```(?:orchestrator-response-v1|json|unset)?\n(.*?)\n```", response, re.S)
            assert match and json.loads(match.group(1)) == {"schema_version": "1.0"}

    if args.resume_handle:
        for index, request in enumerate(args.completed_request_id):
            check_response(index, conversation.retrieve(request))
    for index, (prompt, expected) in enumerate(turns):
        if args.resume_handle and index < len(args.completed_request_id):
            continue
        request = str(uuid.uuid4())
        print("Request", request, flush=True)
        assert conversation.submit(prompt, request)["state"] == "submitted"
        resumed = Conversation(conversation.handle, session=args.session)
        try:
            resumed.submit(prompt, request)
        except ConversationError:
            pass
        else:
            raise AssertionError("Duplicate submission was accepted")
        status = resumed.wait(request, timeout=180, poll_interval=3, stable_seconds=3)
        assert status["state"] == "completed", status
        check_response(index, resumed.retrieve(request))
    if args.long_prompt:
        sections = [
            f"## Example {n}\n\nReview the following synthetic change.\n\n"
            f"```python\nvalue_{n} = {n}\n```\n"
            for n in range(100)
        ]
        prompt = "\n".join(sections) + "\nReply with exactly LONG_PROMPT_OK."
        request = str(uuid.uuid4())
        print("Long request", request, flush=True)
        assert conversation.submit(prompt, request)["state"] == "submitted"
        assert conversation.wait(request, timeout=300, poll_interval=3, stable_seconds=3)["state"] == "completed"
        assert conversation.retrieve(request).strip() == "LONG_PROMPT_OK"
    if args.exercise_recovery:
        request = str(uuid.uuid4())
        print("Recovery request", request, flush=True)
        conversation.submit("Write a numbered list from 1 to 50. End with RECOVERY_OK.", request)
        subprocess.run(["node", str(Path(__file__).with_name("interrupt_gemini_qualification.mjs")),
                        conversation.handle, request], check=True)
        resumed = Conversation(conversation.handle, session=args.session)
        status = resumed.wait(request, timeout=300, poll_interval=3, stable_seconds=3)
        assert status["state"] == "completed", status
        assert resumed.retrieve(request).rstrip().endswith("RECOVERY_OK")
        try:
            resumed.submit("Write a numbered list from 1 to 50. End with RECOVERY_OK.", request)
        except ConversationError:
            pass
        else:
            raise AssertionError("Interrupted request was replayed")
    print("Live persistent conversation passed", flush=True)


if __name__ == "__main__":
    main()
