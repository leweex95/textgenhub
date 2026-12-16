"""The three preflight checks must stay identical and run before live dispatch."""
from pathlib import Path
import re


def test_reusable_acceptance_admission_blocks_are_identical():
    path = Path(__file__).resolve().parents[1] / ".github/workflows/psyche-browser-acceptance.yml"
    text = path.read_text(encoding="utf-8")
    start = "          $dir=Join-Path $env:LOCALAPPDATA 'textgenhub'\n"
    end = "          if ($env:RUN_LIVE -ceq 'true' -and ($env:PRIOR_CONFIRMED -cne 'true' -or -not $ready -or $env:GITHUB_RUN_ATTEMPT -ne '1')) { throw 'Host admission blocked; no new execution' }\n"
    assert text.count(start) == text.count(end) == 3
    blocks = [part.split(end, 1)[0] + end for part in text.split(start)[1:]]
    assert len(set(blocks)) == 1
    assert "^[0-9]{1,20}$" in blocks[0]
    assert "^[a-f0-9]{64}$" in blocks[0]
    assert "replay_permitted" in blocks[0]
    invocation = "& $python tests/integration/n8n_direct_smoke.py --n8n-cli $n8n --self-hosted-textgenhub"
    assert text.count(invocation) == 1
    assert text.rindex(end) < text.rindex("Remove-Item Env:GH_TOKEN") < text.index(invocation)
    assert "if: inputs.run_live && inputs.prior_run_reconciled && github.run_attempt == 1 && github.ref ==" in text
    assert "  workflow_dispatch:" in text
    assert "  push:" not in text and "  pull_request:" not in text


def test_acceptance_uses_supported_node_and_verified_dependency_cache():
    path = Path(__file__).resolve().parents[1] / ".github/workflows/psyche-browser-acceptance.yml"
    text = path.read_text(encoding="utf-8").split("  acceptance:", 1)[1]
    assert "node-version: '22'" in text
    assert "npm.cmd ci --prefer-offline --no-audit --no-fund" in text
    assert "scripts/n8n_dependency_cache.py" in text
    assert "$env:PSYCHE_N8N_CLI" in text
    assert text.index("Host admission blocked; no new execution") < text.index("scripts/n8n_dependency_cache.py")
    assert "Fresh runtime required; do not replay" in text
    assert "n8n CLI version 2.8.4 verified before acceptance" in text
    assert text.index("n8n CLI version 2.8.4 verified before acceptance") < text.index("Genuine synthetic native acceptance without paid API")


def test_guarded_acceptance_exact_checkout_and_verification_pins_agree():
    path = Path(__file__).resolve().parents[1] / ".github/workflows/psyche-browser-acceptance.yml"
    text = path.read_text(encoding="utf-8")
    pins = dict((checkout, sha) for sha, checkout in re.findall(
        r"(?m)^          ref: '([a-f0-9]{40})'\n          path: (m9-(?:preflight|textgenhub|psyche))-", text
    ))
    assert set(pins) == {"m9-preflight", "m9-textgenhub", "m9-psyche"}
    assert len(re.findall(r"(?m)^          path: m9-(?:preflight|textgenhub|psyche)-", text)) == 3
    assert pins["m9-preflight"] == pins["m9-textgenhub"]
    assert f"repository: leweex95/psyche\n          ref: '{pins['m9-psyche']}'\n          path: m9-psyche-" in text
    assert f"if ((git rev-parse HEAD) -cne '{pins['m9-preflight']}')" in text
    for checkout in ("m9-textgenhub", "m9-psyche"):
        verification = f'if ((git -C "{checkout}-$env:GITHUB_RUN_ID" rev-parse HEAD) -cne \'{pins[checkout]}\')'
        assert text.count(verification) == 1
        assert text.index(verification) < text.index("Genuine synthetic native acceptance without paid API")
