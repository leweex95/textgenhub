import importlib.util
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location(
    "n8n_dependency_cache", Path(__file__).resolve().parents[1] / "scripts/n8n_dependency_cache.py"
)
cache = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cache)


def setup_fake(deps):
    pkg = deps / cache.PACKAGE
    (pkg / "bin").mkdir(parents=True)
    (pkg / "package.json").write_text('{"name":"n8n","version":"2.8.4"}')
    (pkg / "bin/n8n").write_text("synthetic CLI")
    (deps / "package-lock.json").write_text('{"packages":{"node_modules/n8n":{"version":"2.8.4"}}}')


def verify_fake(cli):
    assert cli.read_text() == "synthetic CLI"


def test_cold_then_warm_verified_cache(tmp_path):
    root = tmp_path / "cache"
    cli, first = cache.prepare(root, {"node": "fake"}, setup_fake, verify_fake)
    second_cli, second = cache.prepare(root, {"node": "fake"}, lambda _: pytest.fail("unexpected install"), verify_fake)
    assert cli == second_cli and not first["cache_hit"] and second["cache_hit"]
    assert first["dependency_sha256"] == second["dependency_sha256"]
    assert first["provider_calls"] == second["provider_calls"] == 0


@pytest.mark.parametrize("damage", ["modify", "extra", "missing", "manifest"])
def test_cache_damage_blocks_without_reinstall(tmp_path, damage):
    root = tmp_path / "cache"
    cli, _ = cache.prepare(root, {}, setup_fake, verify_fake)
    entry = root / cache.cache_key({})
    if damage == "modify":
        cli.write_text("changed")
    elif damage == "extra":
        (entry / "deps/extra").write_text("unexpected")
    elif damage == "missing":
        cli.unlink()
    else:
        (entry / "manifest.json").write_text("{}")
    with pytest.raises((RuntimeError, OSError)):
        cache.prepare(root, {}, lambda _: pytest.fail("must not replace cache"), verify_fake)
    assert entry.is_dir()


def test_version_and_tool_identity_do_not_cross_reuse(tmp_path):
    root = tmp_path / "cache"
    cli, _ = cache.prepare(root, {"node": "one"}, setup_fake, verify_fake)
    other, report = cache.prepare(root, {"node": "two"}, setup_fake, verify_fake)
    assert other != cli and not report["cache_hit"]


def test_retained_build_lock_is_never_reset(tmp_path):
    lock = tmp_path / (cache.cache_key({}) + ".lock")
    lock.write_text("prior uncertain build")
    with pytest.raises(FileExistsError):
        cache.prepare(tmp_path, {}, lambda _: pytest.fail("unexpected install"), verify_fake)
    assert lock.read_text() == "prior uncertain build"


def test_failed_build_does_not_publish(tmp_path):
    def fail(deps):
        setup_fake(deps)
        raise RuntimeError("installation failed")
    with pytest.raises(RuntimeError, match="installation failed"):
        cache.prepare(tmp_path, {}, fail, verify_fake)
    assert not (tmp_path / cache.cache_key({})).exists()


def test_cli_probe_modification_blocks_publication(tmp_path):
    def modify(cli):
        cli.write_text("unexpected probe write")
    with pytest.raises(RuntimeError, match="cache_changed_by_probe"):
        cache.prepare(tmp_path, {}, setup_fake, modify)
    assert not (tmp_path / cache.cache_key({})).exists()


def test_expected_warm_cache_cannot_trigger_install(tmp_path):
    with pytest.raises(RuntimeError, match="expected_verified_cache_missing"):
        cache.prepare(tmp_path, {}, lambda _: pytest.fail("unexpected install"), verify_fake, expect_hit=True)
