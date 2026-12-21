"""Checks run at the end of every build; any failure stops it."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import paperlib as P
from paperlib import BuildError, REPO

ALLOWED_SUFFIXES = {".tex", ".pdf", ".md", ".json"}
MIN_LEN = 25


def _strings(obj, out: set[str]) -> None:
    if isinstance(obj, str):
        # natural-language text only: identifiers such as a judge model ID or a hash are metadata, not held-out content
        if len(obj.strip()) >= MIN_LEN and " " in obj.strip():
            out.add(obj.strip())
    elif isinstance(obj, dict):
        for v in obj.values():
            _strings(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _strings(v, out)


def nugget_strings(doc) -> set[str]:
    """The held-out text of a nugget file: its cases (questions, references, key points). Its metadata (model id, status, set name) is not held-out text."""
    s: set[str] = set()
    _strings(doc.get("cases", doc) if isinstance(doc, dict) else doc, s)
    return s


def heldout_references() -> list[tuple[str, set[str]]]:
    """Held-out text that exists on this machine. None of it is in git, so a clean checkout may have none of it."""
    refs = []
    private = Path(os.environ.get("HC_PRIVATE_DIR", Path.home() / "Documents" / "velora-eval-archives" / "human-calibration"))
    cands = [("human-calibration/items.json", private / "items.json")]
    cands += [(f"eval/nuggets/{p.name}", p) for p in sorted((REPO / "eval" / "nuggets").glob("*.json")) if "sha256" not in p.name]
    cands += [(str(p.relative_to(REPO)), p) for p in sorted((REPO / ".benchmarks").glob("**/held_out.json"))] if (REPO / ".benchmarks").exists() else []
    for name, p in cands:
        s: set[str] = set()
        if p.is_file():
            try:
                doc = json.loads(p.read_text())
                if name.startswith("eval/nuggets/"):
                    s = nugget_strings(doc)
                else:
                    _strings(doc, s)
            except ValueError:
                continue
        refs.append((name, s))
    return refs


def scan_for_heldout(out_dir: Path, refs=None) -> dict:
    refs = heldout_references() if refs is None else refs
    texts = []
    for p in sorted(out_dir.rglob("*")):
        if p.is_file():
            if p.suffix not in ALLOWED_SUFFIXES:
                raise BuildError(f"unexpected file type in out/: {p.relative_to(out_dir)}")
            if p.suffix != ".pdf":
                texts.append((p, p.read_text()))
    report, hits = [], []
    for name, strs in refs:
        report.append({"reference": name, "present": bool(strs), "strings": len(strs)})
        for s in strs:
            for p, t in texts:
                if s in t:
                    hits.append(f"{p.relative_to(out_dir)} contains held-out text from {name}: {s[:40]!r}")
    if hits:
        raise BuildError("held-out text found in out/:\n" + "\n".join(hits[:10]))
    present = sum(1 for r in report if r["present"])
    return {"references": report, "mode": "text scan" if present else "structural only (no held-out text on this machine)", "files_scanned": len(texts)}


def check_freeze() -> dict:
    p = subprocess.run(["node", "eval/freeze.cjs", "--check"], cwd=REPO, capture_output=True, text=True, timeout=300)
    last = (p.stdout + p.stderr).strip().splitlines()[-1:] or [""]
    if p.returncode != 0:
        raise BuildError("node eval/freeze.cjs --check failed: " + last[0])
    return {"passed": True, "line": last[0]}


def check_numbers(items: dict) -> dict:
    for k, v in items.items():
        for f in ("source", "run", "commit"):
            if not v.get(f):
                raise BuildError(f"number {k} has no {f}")
    return {"numbers": len(items)}


def check_all_runs_read(runs: dict) -> dict:
    unread = [r.rel for r in runs.values() if not r.used]
    if unread:
        raise BuildError("registered runs the build never read (remove them from the list or use them): " + ", ".join(unread))
    return {"runs_read": len(runs)}


def newer_runs_not_used() -> dict:
    """Runs in the same families that are newer than the newest registered run of that family (informational; they are never read)."""
    import registry
    out = {}
    for fam, others in registry.unused_runs().items():
        newest = max(r.split("/")[1] for r in registry.RUNS if r.startswith(fam + "/"))
        newer = [o for o in others if o > newest]
        if newer:
            out[fam] = newer
    return out
