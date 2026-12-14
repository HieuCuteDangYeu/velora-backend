"""Shared paths and loaders of the Goal 9B pipeline. Held-out text never leaves PRIVATE: git gets code, scores and hashes only."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
for sub in ("stats", "gen_ablation", "human_calibration"):
    sys.path.insert(0, str(REPO / "eval" / sub))

import velora_stats as S  # noqa: E402
import velora_stats_ext as X  # noqa: E402
import velora_stats_gen as G  # noqa: E402

RUN_4B = REPO / "eval/results/gen_ablation/20261209T163918Z"
HC_RUN = REPO / "eval/results/human-calibration/20261214T141115Z"
PRIVATE = Path(os.environ.get("STATS9B_PRIVATE_DIR", Path.home() / "Documents/velora-eval-archives/stats-9b"))
HC_PRIVATE = Path(os.environ.get("HC_PRIVATE_DIR", Path.home() / "Documents/velora-eval-archives/human-calibration"))
RESAMPLES = 10_000
SEED = S.DEFAULT_SEED
CONFIG_ORDER = ["full", "naive_rag", "no_verifier", "no_sufficiency_check", "transcript_only", "no_reranker", "no_evidence_guardrail"]


class InputMismatch(RuntimeError):
    """A recomputed value or a hash differs from what is committed: the pipeline stops rather than report new numbers on shaky ground."""


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_json(path: Path):
    with open(path, encoding="utf8") as fh:
        return json.load(fh)


def git(*args: str) -> str:
    return subprocess.run(["git", "-C", str(REPO), *args], capture_output=True, text=True, check=True).stdout.strip()


def analyze_module():
    """eval/gen_ablation/analyze.py under a private module name (other goals have an analyze.py of their own)."""
    spec = importlib.util.spec_from_file_location("gen_ablation_analyze_4b", REPO / "eval/gen_ablation/analyze.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def ensure_archive_4b() -> dict:
    """Check the Goal 4b archive against the hash in its manifest and extract it once into PRIVATE/work-4b."""
    manifest = load_json(RUN_4B / "manifest.json")
    path = Path(manifest["archive"]["path"])
    actual = sha256_file(path)
    if actual != manifest["archive"]["sha256"]:
        raise InputMismatch(f"archive hash {actual} differs from the manifest's {manifest['archive']['sha256']}")
    work = PRIVATE / "work-4b"
    stamp = work / ".archive-sha256"
    if not (stamp.exists() and stamp.read_text() == actual):
        subprocess.run(["rm", "-rf", str(work)], check=True)
        work.mkdir(parents=True, exist_ok=True, mode=0o700)
        subprocess.run(["tar", "xzf", str(path), "-C", str(work)], check=True)
        stamp.write_text(actual)
    return {"path": str(path), "sha256": actual, "work": work, "scoreRun": manifest["judge"]["scoreRun"], "generationRun": RUN_4B.name}


def read_items(directory: Path) -> list[dict]:
    return [load_json(f)["result"] for f in sorted((directory / "items").glob("*.json"))]


def score_records_4b() -> tuple[list[dict], dict]:
    arc = ensure_archive_4b()
    recs = read_items(arc["work"] / "eval/results/gen_ablation_judge" / arc["scoreRun"])
    return recs, arc


def fmt(x, digits: int = 4):
    return "" if x is None else (f"{x:.{digits}f}" if isinstance(x, float) else x)


def write_csv(path: Path, rows: list[dict], columns: list[str] | None = None) -> None:
    import csv
    columns = columns or (list(rows[0].keys()) if rows else [])
    with open(path, "w", newline="", encoding="utf8") as fh:
        w = csv.writer(fh)
        w.writerow(columns)
        for r in rows:
            w.writerow([fmt(r.get(c)) for c in columns])
