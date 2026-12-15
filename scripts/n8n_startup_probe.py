import json, os, pathlib, socket, subprocess, sys, tempfile, time, urllib.request, urllib.error
cli = pathlib.Path(os.environ["PSYCHE_N8N_CLI"])
def emit(**v):
    print(json.dumps({"schema_version": 1, "provider_calls": 0, "source_run": 49663656579, "cache_phase": os.environ.get("PSYCHE_CACHE_PHASE"), **v}), flush=True)
if not cli.is_file():
    emit(state="fresh_dependency_tree_unavailable", startup_verified=False)
    sys.exit(1)
if os.environ.get("RUNNER_ENVIRONMENT") != "self-hosted" or os.environ.get("GITHUB_RUN_ATTEMPT") != "1":
    raise SystemExit("Unexpected runner admission")
allowed = ("PATH", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "HOMEDRIVE", "HOMEPATH", "SYSTEMDRIVE")
env = {k: os.environ[k] for k in allowed if k in os.environ}
env.update({"N8N_DIAGNOSTICS_ENABLED":"false","N8N_VERSION_NOTIFICATIONS_ENABLED":"false","N8N_PERSONALIZATION_ENABLED":"false","PSYCHE_N8N_LIVE":"0","PSYCHE_N8N_TEXTGENHUB":"0","PSYCHE_N8N_TEXTGENHUB_UNATTENDED":"0"})
v = subprocess.run(["node", str(cli), "--version"], env=env, capture_output=True, timeout=60)
if v.returncode or b"2.8.4" not in v.stdout.splitlines():
    emit(state="fresh_cli_version_unverified", startup_verified=False, returncode=v.returncode)
    sys.exit(1)
with socket.socket() as a, socket.socket() as b:
    a.bind(("127.0.0.1",0)); b.bind(("127.0.0.1",0))
    port, broker = a.getsockname()[1], b.getsockname()[1]
with tempfile.TemporaryDirectory(prefix="psyche-startup-diagnostic-") as tmp:
    env.update({"N8N_USER_FOLDER":tmp,"N8N_PORT":str(port),"N8N_HOST":"127.0.0.1","N8N_PROTOCOL":"http","N8N_LISTEN_ADDRESS":"127.0.0.1","N8N_SECURE_COOKIE":"false","DB_TYPE":"sqlite","N8N_BLOCK_ENV_ACCESS_IN_NODE":"true","N8N_RUNNERS_ENABLED":"true","N8N_RUNNERS_MODE":"internal","N8N_RUNNERS_BROKER_PORT":str(broker),"N8N_RUNNERS_BROKER_LISTEN_ADDRESS":"127.0.0.1","NODES_EXCLUDE":'["n8n-nodes-base.localFileTrigger"]'})
    log=pathlib.Path(tmp)/"startup.log"
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with log.open("wb") as stream:
        process=subprocess.Popen(["node",str(cli),"start"],cwd=tmp,env=env,stdout=stream,stderr=subprocess.STDOUT)
        started=time.monotonic(); next_emit=0; passed=False
        try:
            while time.monotonic()-started < 300:
                code=process.poll(); status=None
                with log.open("rb") as reader:
                    reader.seek(max(0,log.stat().st_size-100000))
                    tail=reader.read().decode("utf-8",errors="replace")
                lower=tail.casefold()
                if code is None:
                    try:
                        with opener.open(f"http://127.0.0.1:{port}/healthz/readiness",timeout=2) as response:
                            status=response.status
                    except urllib.error.HTTPError as error:
                        status=error.code
                    except (OSError,ValueError):
                        pass
                runner='Registered runner "JS Task Runner"' in tail
                editor="Editor is now accessible via:" in tail
                passed=code is None and status==200 and runner and editor
                elapsed=time.monotonic()-started
                if passed or code is not None or elapsed>=next_emit:
                    emit(state="ready" if passed else "starting" if code is None else "exited", startup_verified=passed, elapsed_seconds=round(elapsed,1), http_status=status, process_returncode=code, runner_registered=runner, editor_ready=editor, sqlite_binding_error=any(x in lower for x in ("could not locate the bindings file","sqlite package has not been found installed","cannot find module 'sqlite3'")), address_in_use="eaddrinuse" in lower, module_not_found="module_not_found" in lower, migration_seen="migration" in lower)
                    next_emit=elapsed+15
                if passed or code is not None:
                    break
                time.sleep(2)
            if not passed:
                emit(state="startup_not_verified", startup_verified=False, elapsed_seconds=round(time.monotonic()-started,1))
        finally:
            if process.poll() is None:
                subprocess.run(["taskkill.exe","/PID",str(process.pid),"/T","/F"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15,check=False)
                if process.poll() is None: process.kill()
                process.wait(timeout=15)
        if not passed:
            sys.exit(1)
