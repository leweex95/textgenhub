"""Trusted Windows runner dependency cache; never cache n8n user state.

A manifest detects accidental modification, not a malicious runner account.
An invalid or interrupted cache fails closed; no automatic deletion/repair.
This module is called only by trusted acceptance workflow code. It does not
inspect browser sessions, create workflows, or contact model providers.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time

VERSION = "2.8.4"
SCHEMA = 1
PACKAGE = Path("node_modules/n8n")
CLI = PACKAGE / "bin/n8n"


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def regular(path: Path, *, directory=False):
    info = path.lstat()
    require(not path.is_symlink() and not (getattr(info, "st_file_attributes", 0) & 0x400),
            "cache_reparse_point")
    require(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode),
            "cache_unexpected_file_type")
    return info


def digest_tree(root: Path) -> tuple[str, int, int]:
    """Hash the exact path inventory and every installed byte, including lockfile."""
    regular(root, directory=True)
    total = files = 0
    digest = hashlib.sha256()

    def fail(error):
        raise error

    for directory, dirs, names in os.walk(root, topdown=True, followlinks=False, onerror=fail):
        base = Path(directory)
        dirs.sort()
        names.sort()
        for name in dirs:
            path = base / name
            regular(path, directory=True)
            relative = path.relative_to(root).as_posix().encode("utf-8")
            digest.update(b"D" + len(relative).to_bytes(4, "big") + relative)
        for name in names:
            path = base / name
            before = regular(path)
            relative = path.relative_to(root).as_posix().encode("utf-8")
            digest.update(b"F" + len(relative).to_bytes(4, "big") + relative)
            digest.update(before.st_size.to_bytes(8, "big"))
            with path.open("rb") as stream:
                content_hash = hashlib.file_digest(stream, "sha256").digest()
            after = regular(path)
            require((before.st_size, before.st_mtime_ns) == (after.st_size, after.st_mtime_ns),
                    "cache_changed_during_verification")
            digest.update(content_hash)
            total += before.st_size
            files += 1
    require(files > 0, "cache_empty")
    return digest.hexdigest(), files, total


def exact_package(root: Path):
    for relative in (Path("package-lock.json"), PACKAGE / "package.json", CLI):
        regular(root / relative)
    pkg = json.loads((root / PACKAGE / "package.json").read_text(encoding="utf-8"))
    lock = json.loads((root / "package-lock.json").read_text(encoding="utf-8"))
    require(pkg.get("name") == "n8n" and pkg.get("version") == VERSION, "cache_wrong_n8n_package")
    require(lock.get("packages", {}).get("node_modules/n8n", {}).get("version") == VERSION,
            "cache_wrong_n8n_lock")


def cache_key(identity: dict) -> str:
    return hashlib.sha256(json.dumps({"schema": SCHEMA, "n8n": VERSION, **identity},
                                     sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def prepare(root: Path, identity: dict, install, verify, *, expect_hit=False):
    """Populate once; validate all bytes before reuse. No runtime database reuse."""
    root.mkdir(parents=True, exist_ok=True)
    regular(root, directory=True)
    key = cache_key(identity)
    entry = root / key
    lock = root / (key + ".lock")
    # Exclusive publication and validation. A retained lock is never removed by
    # another invocation; operator must inspect an interrupted cache build.
    fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    staging = None
    started = time.monotonic()
    try:
        hit = entry.exists() or entry.is_symlink()
        require(hit or not expect_hit, "expected_verified_cache_missing")
        if hit:
            regular(entry, directory=True)
            require(set(p.name for p in entry.iterdir()) == {"deps", "manifest.json"},
                    "cache_invalid_inventory")
            manifest = entry / "manifest.json"
            regular(manifest)
            require(manifest.stat().st_size <= 8192, "cache_invalid_manifest")
            expected = json.loads(manifest.read_text(encoding="utf-8"))
            deps = entry / "deps"
        else:
            staging = Path(tempfile.mkdtemp(prefix=key + "-build-", dir=root))
            deps = staging / "deps"
            deps.mkdir()
            install(deps)
            expected = None
        exact_package(deps)
        sha, count, size = digest_tree(deps)
        observed = {"schema": SCHEMA, "key": key, "sha256": sha,
                    "files": count, "bytes": size}
        if hit:
            require(expected == observed, "cache_integrity_mismatch")
        verify(deps / CLI)
        # Verify must not write into the dependency tree. Verify the whole
        # tree again only for new entries before their atomic publication.
        if not hit:
            require(digest_tree(deps) == (sha, count, size), "cache_changed_by_probe")
            (staging / "manifest.json").write_text(json.dumps(observed), encoding="utf-8")
            staging.rename(entry)
            staging = None
        report = {"schema_version": SCHEMA, "cache_hit": hit, "n8n_version": VERSION,
                  "dependency_sha256": sha, "file_count": count, "byte_count": size,
                  "elapsed_seconds": round(time.monotonic() - started, 1),
                  "provider_calls": 0}
        return entry / "deps" / CLI, report
    finally:
        if staging is not None:
            # Remove only this invocation's fresh staging directory, never
            # any published cache or user/runtime state.
            shutil.rmtree(staging)
        lock.unlink()


def clean_env():
    # Keep only process/toolchain necessities; no GitHub/API tokens or owner
    # provider settings reach npm lifecycle scripts or the version probe.
    names = {"PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP",
             "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMFILES",
             "PROGRAMFILES(X86)", "PROGRAMDATA", "HOMEDRIVE", "HOMEPATH", "SYSTEMDRIVE",
             "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER",
             "OS", "VCINSTALLDIR", "VSINSTALLDIR", "PYTHON"}
    return {k: v for k, v in os.environ.items() if k.upper() in names}


def checked_output(command, env):
    result = subprocess.run(command, env=env, capture_output=True, check=True, timeout=90)
    return result.stdout.decode("utf-8", errors="strict").strip()


def main():
    require(os.name == "nt" and os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("RUNNER_ENVIRONMENT") == "self-hosted",
            "trusted_self_hosted_windows_required")
    require(os.environ.get("GITHUB_REPOSITORY") == "leweex95/textgenhub",
            "unexpected_repository")
    require(os.environ.get("GITHUB_RUN_ATTEMPT") == "1", "unexpected_attempt")
    ref = os.environ.get("GITHUB_REF", "")
    require(ref in {"refs/heads/master", "refs/heads/acceptance/n8n-cache-benchmark"},
            "unexpected_cache_workflow_ref")
    tool_root = Path(os.environ["RUNNER_TOOL_CACHE"])
    require(tool_root.is_absolute() and tool_root.is_dir(), "runner_tool_cache_unavailable")
    regular(tool_root, directory=True)
    env = clean_env()
    # Resolve exact trusted tooling before invoking subprocesses.
    node = shutil.which("node")
    npm = shutil.which("npm.cmd")
    require(node and npm, "runner_node_or_npm_missing")
    runtime = checked_output([node, "-p", "JSON.stringify([process.version,process.versions.modules,process.platform,process.arch])"], env)
    node_version, abi, platform, arch = json.loads(runtime)
    npm_version = checked_output([npm, "--version"], env)
    require(re.fullmatch(r"v22\.\d+\.\d+", node_version) and platform == "win32"
            and re.fullmatch(r"\d+", abi) and re.fullmatch(r"\d+\.\d+\.\d+", npm_version),
            "unexpected_node_npm_contract")
    identity = {"node": node_version, "abi": abi, "platform": platform, "arch": arch,
                "npm": npm_version, "helper_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}

    def install(deps):
        with tempfile.TemporaryDirectory(prefix="psyche-npm-config-") as tmp:
            config = Path(tmp) / "npmrc"
            global_config = Path(tmp) / "global-npmrc"
            config.write_text("", encoding="utf-8")
            global_config.write_text("", encoding="utf-8")
            subprocess.run([npm, "install", "--prefix", str(deps), "--save-exact", "--package-lock=true",
                            "--prefer-offline", "--no-audit", "--no-fund",
                            "--registry=https://registry.npmjs.org/", "--userconfig", str(config),
                            "--globalconfig", str(global_config), "n8n@" + VERSION],
                           env=env, check=True, timeout=1800)

    def verify(cli):
        with tempfile.TemporaryDirectory(prefix="psyche-n8n-version-") as tmp:
            local_env = {**env, "N8N_USER_FOLDER": tmp, "N8N_DIAGNOSTICS_ENABLED": "false",
                         "N8N_VERSION_NOTIFICATIONS_ENABLED": "false"}
            result = subprocess.run([node, str(cli), "--version"], env=local_env, cwd=tmp,
                                    capture_output=True, check=True, timeout=90)
            require(VERSION.encode() in result.stdout.splitlines(), "cache_cli_version_unverified")

    cli, report = prepare(tool_root / "psyche-n8n-dependencies-v1", identity, install, verify,
                          expect_hit=os.environ.get("PSYCHE_CACHE_EXPECT_HIT") == "1")
    print(json.dumps(report, sort_keys=True), flush=True)
    require("\n" not in str(cli) and "\r" not in str(cli), "invalid_cli_path")
    with Path(os.environ["GITHUB_ENV"]).open("a", encoding="utf-8") as stream:
        stream.write(f"PSYCHE_N8N_CLI={cli}\n")


if __name__ == "__main__":
    main()
