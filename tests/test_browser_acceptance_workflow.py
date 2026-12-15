"""The three preflight checks must stay identical and run before live dispatch."""
from pathlib import Path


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
    assert text.rindex(end) < text.index("Remove-Item Env:GH_TOKEN") < text.index(invocation)
    assert "if: inputs.run_live && inputs.prior_run_reconciled && github.run_attempt == 1" in text
    assert "  workflow_dispatch:" in text
    assert "  push:" not in text and "  pull_request:" not in text
