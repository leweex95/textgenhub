"""Unattended, resumable qualification for explicitly addressed conversations."""
import argparse
import asyncio
import contextlib
import json
import os
from pathlib import Path
import sys
import subprocess
import time
import uuid

from .webui.chatgpt import Conversation, ConversationError
from .webui import gemini

PROVIDER = "chatgpt"


def select_provider(provider):
    global Conversation, ConversationError, PROVIDER
    from .webui import chatgpt
    module = {"chatgpt": chatgpt, "gemini": gemini}[provider]
    Conversation, ConversationError = module.Conversation, module.ConversationError
    PROVIDER = provider

MIN_INTERVAL = 300


def tested_commit():
    """Identify the tracked source checkout, never an unrelated caller's repository."""
    source = Path(__file__).resolve()
    try:
        def git(*args):
            return subprocess.check_output(["git", "-C", str(source.parent), *args],
                                           stderr=subprocess.DEVNULL, text=True).strip()
        root = Path(git("rev-parse", "--show-toplevel")).resolve()
        relative = source.relative_to(root).as_posix()
        git("ls-files", "--error-unmatch", "--", ":(top)" + relative)
        if git("status", "--porcelain", "--untracked-files=no"):
            return None
        return git("rev-parse", "HEAD")
    except (OSError, ValueError, subprocess.CalledProcessError):
        return None


def save(path, data):
    temp = path.with_suffix(path.suffix + ".tmp")
    with temp.open("w", encoding="utf-8") as stream:
        json.dump(data, stream, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temp, path)


@contextlib.contextmanager
def exclusive(path):
    # OS locks are released on process exit. Keep the lock file for stable identity.
    with path.open("a+b") as stream:
        stream.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def metrics():
    return dict(submitted=0, completed=0, retrievalSucceeded=0, retrievalFailed=0,
                identityViolations=0, duplicateSubmissions=None, unintendedCreations=None,
                unintendedDeletions=None, interruptionsDetected=0, interruptionsRecovered=0,
                lostCompletedResponses=0, manualInterventions=0, restrictions=0, outages=0)


def resume_evidence(data, automatic):
    """Record the supervisor's declared restart mode before reconciliation."""
    m = data["metrics"]
    if automatic:
        if not data.get("pendingProcessRecovery"):
            m["interruptionsDetected"] += 1
            data["pendingProcessRecovery"] = True
    else:
        m["manualInterventions"] += 1


def complete_process_recovery(data):
    if data.pop("pendingProcessRecovery", False):
        data["metrics"]["interruptionsRecovered"] += 1


def supervise(argv, checkpoint, max_restarts=2):
    """Restart a crashed worker only from its existing checkpoint."""
    child_args = [arg for arg in argv if arg != "--supervise"]
    for attempt in range(max_restarts + 1):
        code = subprocess.run([sys.executable, "-m", "textgenhub.endurance", *child_args]).returncode
        # 2 is a deliberate qualification failure, and interrupts must stop.
        if code in (0, 2, 130, -2, 3221225786) or not checkpoint.exists() or attempt == max_restarts:
            return code
        child_args = [arg for arg in child_args if arg not in ("--resume", "--automatic-resume")]
        child_args += ["--resume", "--automatic-resume"]
    return 1


def verdict(data, now):
    m = data["metrics"]
    elapsed = now - data["started"]
    rounds = [len(c["requests"]) for c in data["conversations"]]
    pending = any(r["phase"] != "verified" for c in data["conversations"] for r in c["requests"])
    bad = ("retrievalFailed", "identityViolations", "duplicateSubmissions", "unintendedCreations",
           "unintendedDeletions", "lostCompletedResponses", "manualInterventions", "restrictions", "outages")
    observed = all(m[k] is not None for k in ("duplicateSubmissions", "unintendedCreations", "unintendedDeletions"))
    passed = (observed and data.get("scopeChecks", 0) >= 2 and data.get("duplicateChecks", 0) == m["submitted"] and
              bool(data.get("testedCommit")) and data.get("lastRound", data["started"]) >=
              data["started"] + data["duration"] - 2 * data["interval"] and
              data["duration"] >= 28800 and elapsed >= data["duration"] and len(rounds) >= 2 and min(rounds) >= 2 and
              not pending and m["submitted"] == m["completed"] == m["retrievalSucceeded"] and
              set(data.get("faultTypes", [])) >= {"client", "browser"} and
              m["interruptionsDetected"] > 0 and
              m["interruptionsDetected"] == m["interruptionsRecovered"] and
              not any(m[k] for k in bad) and not data.get("coverageGaps"))
    return "pass" if passed else "fail" if any(m[k] for k in bad) else "incomplete"


async def worker(handle, request, prompt):
    # The parent can terminate this caller after the provider acknowledges submission.
    try:
        result = await asyncio.to_thread(Conversation(handle).submit, prompt, request)
    except ConversationError as exc:
        # The parent must reconcile before retrying even a pre-submission error.
        print(json.dumps({"workerError": exc.state, "operation": getattr(exc, "operation", "unknown"),
                          "kind": getattr(exc, "error_kind", "Error")}), flush=True)
        return
    print(json.dumps(result), flush=True)
    await asyncio.sleep(86400)


async def submit(handle, request, prompt, interrupt):
    if not interrupt:
        return await asyncio.to_thread(Conversation(handle).submit, prompt, request)
    child = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "textgenhub.endurance", "_worker", PROVIDER, handle, request,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        child.stdin.write(prompt.encode())
        await child.stdin.drain()
        child.stdin.close()
        line = await asyncio.wait_for(child.stdout.readline(), 180)
        if not line:
            raise ConversationError("service_unavailable", "Submission acknowledgement unavailable")
        result = json.loads(line)
        if "workerError" in result:
            error = ConversationError(result["workerError"], "Worker submission interrupted")
            error.operation = result.get("operation", "unknown")
            error.error_kind = result.get("kind", "Error")
            raise error
        return result
    finally:
        if child.returncode is None:
            child.kill()
        await child.wait()


async def run(path, data, browser_interrupt=False):
    m = data["metrics"]

    def persist():
        data["updated"] = time.time()
        save(path, data)

    async def verify_scope():
        # Inspect actual open tabs and re-open each addressed conversation.
        # This cannot detect a chat created and closed between observations.
        try:
            for attempt in range(5):
                # Shared browser profiles own one tab. Serialize navigation while
                # inspecting scope; response monitoring remains independent.
                results = []
                for c in data["conversations"]:
                    try:
                        results.append(await asyncio.to_thread(Conversation(c["handle"]).verify, include_visible=True))
                    except Exception as exc:
                        results.append(exc)
                errors = [r for r in results if isinstance(r, BaseException)]
                if not errors:
                    break
                states = [getattr(e, "state", "operation_failed") for e in errors]
                data["lastScopeErrors"] = [
                    {"state": state, "operation": getattr(error, "operation", "unknown"),
                     "kind": getattr(error, "error_kind", "Error")}
                    for state, error in zip(states, errors)]
                if any(not isinstance(e, ConversationError) or e.state not in (
                        "service_unavailable", "conversation_unavailable") for e in errors):
                    raise RuntimeError("scope_unavailable")
                if attempt == 4:
                    raise RuntimeError("scope_unavailable")
                data["scopeRecoveryAttempts"] = data.get("scopeRecoveryAttempts", 0) + 1
                persist()
                await asyncio.sleep(min(2 ** (attempt + 1), 16))
            if any(not r.get("verified") or r.get("conversationId") != c["id"]
                   for c, r in zip(data["conversations"], results)):
                m["identityViolations"] += 1
                raise RuntimeError("identity_mismatch")
            visible = set().union(*(set(r["visibleConversationIds"]) for r in results))
            if "initialVisible" not in data:
                data["initialVisible"] = sorted(visible | {c["id"] for c in data["conversations"]})
            unexpected = visible - set(data["initialVisible"])
            data["unexpectedVisible"] = sorted(set(data.get("unexpectedVisible", [])) | unexpected)
            m["unintendedCreations"] = len(data["unexpectedVisible"])
            m["unintendedDeletions"] = 0  # Every addressed identity was accessible in this observation.
            data["scopeChecks"] = data.get("scopeChecks", 0) + 1
            persist()
            return True
        except (ConversationError, RuntimeError, KeyError):
            m["unintendedDeletions"] = None
            if "scope_unverified" not in data["coverageGaps"]:
                data["coverageGaps"].append("scope_unverified")
            persist()
            return False

    async def recover(c, r):
        client = Conversation(c["handle"])
        try:
            for attempt in range(3):
                status = await asyncio.to_thread(client.wait, r["id"], timeout=3600, poll_interval=15)
                if status.get("state") != "submission_outcome_uncertain" or status.get("reason") not in (
                        "completion_unverified", "history_changed", "turn_not_verified") or attempt == 2:
                    break
                # Reconnect and inspect again after UI hydration. This is read-only.
                await asyncio.sleep(5 * (2 ** attempt))
            if status.get("reason") == "duplicate_user_turn":
                m["duplicateSubmissions"] = (m["duplicateSubmissions"] or 0) + 1
                r["error"] = "duplicate_user_turn"
                persist()
                return False
            if status.get("reason") == "identity_mismatch" or status.get("conversationId") != c["id"]:
                m["identityViolations"] += 1
                r["error"] = "identity_mismatch"
                persist()
                return False
            if status["state"] != "completed":
                state = status["state"]
                r["error"] = state
                r["reason"] = status.get("reason")
                if state in ("usage_limit_reached", "authentication_required"):
                    m["restrictions"] += 1
                elif state == "service_unavailable":
                    m["outages"] += 1
                persist()
                return False
            if r["phase"] == "intent":
                # A crash can occur after submission but before its acknowledgement is saved.
                r["phase"] = "submitted"
                m["submitted"] += 1
            if not r.get("completed"):
                r["completed"] = True
                m["completed"] += 1
                persist()
            registry = await asyncio.to_thread(Conversation.list)
            item = next((entry for entry in registry["conversations"] if entry["handle"] == c["handle"]), None)
            record = next((entry for entry in (item or {}).get("requests", []) if entry["requestId"] == r["id"]), {})
            count = record.get("observedUserTurnCount", 0)
            if record.get("submissionCount", 0) > 1 or count > 1:
                m["duplicateSubmissions"] = (m["duplicateSubmissions"] or 0) + 1
                r["error"] = "duplicate_submission"
                persist()
                return False
            if count != 1:
                if "duplicate_evidence_missing" not in data["coverageGaps"]:
                    data["coverageGaps"].append("duplicate_evidence_missing")
            response = await asyncio.to_thread(client.retrieve, r["id"])
            if response.strip() != r["expected"]:
                r["error"] = "response_mismatch"
                m["retrievalFailed"] += 1
                persist()
                return False
            if count == 1:
                m["duplicateSubmissions"] = m["duplicateSubmissions"] or 0
                data["duplicateChecks"] = data.get("duplicateChecks", 0) + 1
            m["retrievalSucceeded"] += 1
            r["phase"] = "verified"
            r.pop("error", None)
            m["interruptionsRecovered"] += len(r.get("faults", []))
            persist()
            return True
        except (ConversationError, RuntimeError) as exc:
            r["error"] = getattr(exc, "state", "operation_failed")
            m["retrievalFailed"] += 1
            persist()
            return False

    # Resume outstanding intent by inspecting it. Never replay a possibly submitted prompt.
    outstanding = [(c, r) for c in data["conversations"] for r in c["requests"] if r["phase"] != "verified"]
    if outstanding:
        if not all(await asyncio.gather(*(recover(c, r) for c, r in outstanding))):
            return
    complete_process_recovery(data)
    persist()
    while time.time() < data["started"] + data["duration"]:
        due = data.get("nextRound", data["started"])
        if due > time.time():
            await asyncio.sleep(min(due - time.time(), max(0, data["started"] + data["duration"] - time.time())))
            continue
        if not await verify_scope():
            return
        if data.get("lastRound") and time.time() - data["lastRound"] > 2 * data["interval"]:
            if "sampling_gap" not in data["coverageGaps"]:
                data["coverageGaps"].append("sampling_gap")
        data["lastRound"] = time.time()
        data["nextRound"] = data["lastRound"] + data["interval"]
        batch = []
        first = not any(c["requests"] for c in data["conversations"])
        for c in data["conversations"]:
            rid = str(uuid.uuid4())
            expected = "TGH-" + rid
            r = dict(id=rid, expected=expected, phase="intent",
                     interrupted="client" not in data.get("faultTypes", []) and c is data["conversations"][0])
            c["requests"].append(r)
            batch.append((c, r))
        persist()

        async def send(c, r):
            acknowledged = True
            prompt = "Reply with exactly this text, without formatting: " + r["expected"]
            try:
                for attempt in range(3):
                    try:
                        reply = await submit(c["handle"], r["id"], prompt, r["interrupted"])
                        break
                    except ConversationError as exc:
                        r["lastSubmitError"] = {"state": exc.state, "operation": getattr(exc, "operation", "unknown"),
                                                "kind": getattr(exc, "error_kind", "Error")}
                        persist()
                        if (attempt == 2 or exc.state not in
                                ("service_unavailable", "submission_outcome_uncertain")):
                            raise
                        confirmed = await asyncio.to_thread(Conversation(c["handle"]).confirm_unsubmitted, prompt, r["id"])
                        if not confirmed:
                            raise
                        r.setdefault("faults", []).append("pre_submission")
                        m["interruptionsDetected"] += 1
                        persist()
                        await asyncio.sleep(2 ** (attempt + 1))
            except (ConversationError, RuntimeError, asyncio.TimeoutError):
                acknowledged = False
                # The acknowledgement may have been lost after the provider accepted
                # the prompt. Inspect the journal and exact conversation, never resend.
                try:
                    reply = await asyncio.to_thread(Conversation(c["handle"]).wait, r["id"],
                                                    timeout=600, poll_interval=10)
                    if reply.get("state") != "completed":
                        raise RuntimeError("submission_uncertain")
                except (ConversationError, RuntimeError, asyncio.TimeoutError):
                    r["error"] = "submission_uncertain"
                    persist()
                    return False
                r.setdefault("faults", []).append("acknowledgement")
                m["interruptionsDetected"] += 1
                data["faultTypes"] = sorted(set(data.get("faultTypes", [])) | {"acknowledgement"})
            try:
                if reply.get("conversationId") != c["id"]:
                    m["identityViolations"] += 1
                    return False
                r["phase"] = "submitted"
                m["submitted"] += 1
                if r["interrupted"] and acknowledged:
                    m["interruptionsDetected"] += 1
                    r.setdefault("faults", []).append("client")
                    data["faultTypes"] = sorted(set(data.get("faultTypes", [])) | {"client"})
                persist()
                return True
            except (ConversationError, RuntimeError, asyncio.TimeoutError):
                r["error"] = "submission_uncertain"
                persist()
                return False

        # Submissions share the managed browser profile and its single tab.
        # Keep the durable intents independent while serializing browser input.
        sent = [await send(c, r) for c, r in batch]
        if not all(sent):
            return
        if first and browser_interrupt:
            try:
                await asyncio.to_thread(close_browser, data["session"])
            except (OSError, RuntimeError, subprocess.SubprocessError):
                data["coverageGaps"].append("browser_interruption_failed")
                persist()
                return
            data["faultTypes"] = sorted(set(data.get("faultTypes", [])) | {"browser"})
            for c, r in batch:
                r.setdefault("faults", []).append("browser")
                m["interruptionsDetected"] += 1
            persist()
        # Independent read-only polling and retrieval for every addressed conversation.
        if not all(await asyncio.gather(*(recover(c, r) for c, r in batch))):
            return
        if not await verify_scope():
            return


def close_browser(session):
    script = Path(__file__).parent / "webui" / "chatgpt" / "endurance-browser.js"
    subprocess.run(["node", str(script), str(session)], check=True, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=60)


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "_worker":
        select_provider(sys.argv[2])
        asyncio.run(worker(sys.argv[3], sys.argv[4], sys.stdin.read()))
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--url", action="append", default=[])
    parser.add_argument("--session", type=int, default=0)
    parser.add_argument("--provider", choices=("chatgpt", "gemini"), default="chatgpt")
    parser.add_argument("--duration", type=int, default=28800)
    parser.add_argument("--interval", type=int, default=900)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--automatic-resume", action="store_true",
                        help="Declare a restart performed by an unattended supervisor")
    parser.add_argument("--supervise", action="store_true", help="Restart crashed workers up to twice")
    parser.add_argument("--interrupt-browser", action="store_true")
    parser.add_argument("--dedicated-profile-confirmed", action="store_true")
    parser.add_argument("--managed-profile-authorized", action="store_true",
                        help="Operator authorizes closing all tabs and restarting the verified profile")
    args = parser.parse_args()
    select_provider(args.provider)
    if args.automatic_resume and not args.resume:
        parser.error("--automatic-resume requires --resume")
    if args.supervise:
        sys.exit(supervise(sys.argv[1:], args.checkpoint))
    if args.interval < MIN_INTERVAL or args.duration < 1:
        parser.error("interval must be at least 300 seconds and duration positive")
    if args.interrupt_browser and not (args.dedicated_profile_confirmed or args.managed_profile_authorized):
        parser.error("browser interruption requires explicit profile authorization")
    path = args.checkpoint.resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    with exclusive(path.with_suffix(path.suffix + ".lock")):
        if args.resume:
            data = json.loads(path.read_text(encoding="utf-8"))
            if data.get("schema") != 1:
                parser.error("unsupported checkpoint schema")
            if data.get("provider", "chatgpt") != args.provider:
                parser.error("resume requires the original provider")
            if not data.get("testedCommit") or data["testedCommit"] != tested_commit():
                parser.error("resume requires the same clean tracked source commit")
            if data.get("verdict") != "pass":
                resume_evidence(data, args.automatic_resume)
                save(path, data)
        else:
            if path.exists() or len(set(args.url)) < 2:
                parser.error("new runs require a new checkpoint and at least two distinct URLs")
            commit = tested_commit()
            if not commit:
                parser.error("qualification requires a clean tracked source commit")
            clients = [Conversation.attach(url, session=args.session) for url in args.url]
            entries = {entry["handle"]: entry["conversationId"] for entry in Conversation.list()["conversations"]}
            identities = [entries.get(client.handle) for client in clients]
            if None in identities or len(set(identities)) != len(clients):
                parser.error("conversation URLs must address distinct existing conversations")
            data = dict(schema=1, provider=args.provider, testedCommit=commit, started=time.time(), duration=args.duration, interval=args.interval,
                        session=args.session, metrics=metrics(), coverageGaps=[], faultTypes=[],
                        conversations=[dict(handle=c.handle, id=identity, requests=[])
                                       for c, identity in zip(clients, identities)])
            save(path, data)
        try:
            asyncio.run(run(path, data, args.interrupt_browser))
        finally:
            data["updated"] = time.time()
            if data.get("testedCommit") != tested_commit() and "source_changed" not in data["coverageGaps"]:
                data["coverageGaps"].append("source_changed")
            data["metrics"]["lostCompletedResponses"] = sum(
                1 for c in data["conversations"] for r in c["requests"]
                if r.get("completed") and r["phase"] != "verified")
            data["verdict"] = verdict(data, data["updated"])
            save(path, data)
            report = {"schema": 1, "provider": data.get("provider", "chatgpt"), "verdict": data["verdict"], "started": data["started"],
                      "updated": data["updated"], "duration": data["duration"], "interval": data["interval"],
                      "testedCommit": data.get("testedCommit"),
                      "elapsedSeconds": max(0, data["updated"] - data["started"]),
                      "metrics": data["metrics"], "coverageGaps": data["coverageGaps"],
                      "faultTypes": data.get("faultTypes", []),
                      "conversations": [{"id": c["id"], "requests": len(c["requests"])} for c in data["conversations"]],
                      "scopeChecks": data.get("scopeChecks", 0), "duplicateChecks": data.get("duplicateChecks", 0),
                      "scopeRecoveryAttempts": data.get("scopeRecoveryAttempts", 0),
                      "lastScopeErrors": data.get("lastScopeErrors", []),
                      "scope": "Addressed identities and visible dedicated-profile tabs at observation times; transient or external changes are not fully observable."}
            save(path.with_suffix(path.suffix + ".report.json"), report)
            print(json.dumps(report))
        if data["verdict"] != "pass":
            sys.exit(2)


if __name__ == "__main__":
    main()
