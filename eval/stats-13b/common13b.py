"""Shared helpers of the Goal 13B analyses: git state, hashes, CSV writing and a manifest that passes eval/lib/check-run.cjs.

Nothing here reads held-out text. Manifests carry hashes, counts and flags only.
"""
from __future__ import annotations

import csv
import hashlib
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "eval" / "stats"))
sys.path.insert(0, str(REPO / "eval" / "stats-9a"))
sys.path.insert(0, str(REPO / "eval" / "paper"))

import velora_stats as S  # noqa: E402,F401
import velora_stats_ext as X  # noqa: E402,F401

SEED = S.DEFAULT_SEED
RESAMPLES = 10_000
FREEZE_FILES = ("eval/FROZEN.md", "eval/FROZEN-v3.md", "eval/FROZEN-v3-nuggets.md")


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True).stdout.strip()


def sha_file(p: Path) -> str:
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def tree_sha(path: Path, pattern: str = "*") -> dict:
    files = sorted(p for p in Path(path).glob(pattern) if p.is_file())
    h = hashlib.sha256()
    for p in files:
        h.update(f"{p.name} {sha_file(p)}\n".encode())
    return {"path": str(Path(path).relative_to(REPO)), "files": len(files), "sha256_of_name_and_sha256_lines": h.hexdigest()}


def now_ts() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%MZ")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def frozen_prompts() -> dict:
    """The prompt-file hashes of the v3 freeze (read from eval/FROZEN-v3.md), which are the ones every Goal 13B run must match."""
    text = (REPO / "eval/FROZEN-v3.md").read_text()
    block = re.search(r"<!-- freeze-data:begin -->\s*```json\s*(.*?)\s*```\s*<!-- freeze-data:end -->", text, re.S).group(1)
    return json.loads(block)["prompts"]


def write_csv(path: Path, rows: list[dict]) -> None:
    if not rows:
        raise ValueError(f"no rows for {Path(path).name}")
    cols = list(rows[0])
    for r in rows:
        for c in r:
            if c not in cols:
                cols.append(c)
    with open(path, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=cols)
        w.writeheader()
        w.writerows(rows)


def freeze_check_line() -> str:
    p = subprocess.run(["node", "eval/freeze.cjs", "--check"], cwd=REPO, capture_output=True, text=True, timeout=300)
    if p.returncode != 0:
        raise SystemExit("node eval/freeze.cjs --check failed:\n" + (p.stdout + p.stderr)[-600:])
    return " | ".join(l.strip() for l in p.stdout.strip().splitlines())


def write_manifest(out: Path, *, goal: str, command: str, started: str, flags: dict, models: dict, dataset_files: list[Path], inputs: dict,
                   outputs: list[str], counts: dict, status: str = "complete", extra: dict | None = None) -> None:
    excl = [f":!{out.relative_to(REPO)}"] if REPO in Path(out).resolve().parents else []
    dirty = bool(git("status", "--porcelain", "--untracked-files=no", "--", "eval", *excl))
    ds = {str(p.relative_to(REPO)) if REPO in Path(p).parents else str(p): sha_file(p) for p in dataset_files}
    h = hashlib.sha256()
    for k in sorted(ds):
        h.update(f"{k} {ds[k]}\n".encode())
    m = {"manifestVersion": 1, "goal": goal, "status": status, "git": {"commit": git("rev-parse", "HEAD"), "branch": git("branch", "--show-current"), "dirty": dirty},
         "command": command, "startedAt": started, "endedAt": now_iso(), "flags": flags, "models": models, "prompts": frozen_prompts(),
         "dataset": {"sha256": h.hexdigest(), "files": ds}, "frozen": {"checks": freeze_check_line(), "files": list(FREEZE_FILES)},
         "seeds": {"bootstrap_and_permutation": SEED}, "resamples": RESAMPLES, "inputs": inputs,
         "outputs": {n: sha_file(out / n) for n in outputs}, "counts": counts}
    if extra:
        m.update(extra)
    (out / "manifest.json").write_text(json.dumps(m, indent=1) + "\n")
