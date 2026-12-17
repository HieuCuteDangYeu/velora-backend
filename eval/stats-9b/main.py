#!/usr/bin/env python3
"""Goal 9B: stronger statistics for the generation ablation (needs the private held-out archive on this machine).

    eval/stats-9b/run                         write eval/results/stats-9b/<utc timestamp>/ (CSVs, STATS-9B.md, manifest.json): items 1, 2, 3 and the packet description
    eval/stats-9b/run --check <run dir>       regenerate into a temporary folder and fail if any output differs from <run dir>
    eval/stats-9b/run-b <labels-B.json>       once labeller B has exported: kappa and raw agreement between A and B (item 4), into a new folder
    eval/stats-9b/packet                      (re)build the second-labeller packet in the private folder (never overwrites an existing one)
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import common9b as C  # noqa: E402
import gen9b  # noqa: E402
import packet9b  # noqa: E402
import ppi9b  # noqa: E402
import repeats9b  # noqa: E402
import report9b  # noqa: E402

REPO = C.REPO
RESAMPLES = C.RESAMPLES
SEED = C.SEED
OUT_ROOT = REPO / "eval/results/stats-9b"
OUTPUT_FILES = ["cluster_comparisons.csv", "significance_changes.csv", "icc.csv", "per_category.csv", "ppi_video.csv", "repeats_per_config.csv", "repeats_other_metrics.csv",
                "repeats_differences.csv", "repeats_run_verdicts.csv", "repeats_conclusions.csv", "packet_sample.json", "summary.json", "STATS-9B.md"]
B_OUTPUT_FILES = ["agreement_AB.csv", "agreement_AB_packet30.csv", "NOTES-B.md"]


def leak_secrets() -> list[str]:
    """Held-out strings (25+ characters) that must never reach a committed file: the dataset's questions and reference answers, every saved answer, the labelling items."""
    texts: list[str] = []
    ds = REPO / ".benchmarks/rag-remediation-v8-20261027-01/dataset-v8-frame-reviewed-20261027-01/held_out.json"
    if ds.exists():
        for r in C.load_json(ds):
            texts += [r["input"]["question"], r["expectedOutput"].get("referenceAnswer") or ""]
    arc = C.ensure_archive_4b()
    for it in C.read_items(arc["work"] / "eval/results/gen_ablation" / arc["generationRun"]):
        texts.append(it.get("answer") or "")
    items = C.HC_PRIVATE / "items.json"
    if items.exists():
        for it in C.load_json(items)["items"]:
            texts += [it["question"], it["answer"]] + it["claims"] + [n["text"] for n in it["nuggets"]]
    work = C.PRIVATE / "work-repeats"
    if work.exists():
        for d in (work / "eval/results/stats-9b").glob("*/items"):
            for f in d.glob("*.json"):
                texts.append(C.load_json(f)["result"].get("answer") or "")
    return sorted({t.strip() for t in texts if len(t.strip()) >= 25})


def leak_check(paths: list[Path]) -> dict:
    secrets = leak_secrets()
    hits, files = [], 0
    for root in paths:
        for p in ([root] if root.is_file() else sorted(q for q in root.rglob("*") if q.is_file() and "__pycache__" not in q.parts)):
            if p.stat().st_size > 20_000_000:
                continue
            text = p.read_text(encoding="utf8", errors="ignore")
            files += 1
            hits += [f"{p}: {s[:40]!r}" for s in secrets if s in text]
    if hits:
        raise SystemExit("leak check failed, held-out text in committed files:\n  " + "\n  ".join(hits[:10]))
    return {"secrets": len(secrets), "filesScanned": files, "hits": 0}


def git(*args: str) -> str:
    return C.git(*args)


def categories_with_ci(recs):
    return gen9b.category_rows(recs, resamples=RESAMPLES, seed=SEED)


def compute(out: Path, ts: str, freeze: bool, commit: str | None = None) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    recs, arc = C.score_records_4b()
    committed = gen9b.load_committed()
    cluster = gen9b.cluster_comparisons(recs, committed, resamples=RESAMPLES, seed=SEED, verify=RESAMPLES == 10_000)
    changes = [r for r in cluster if r["significance_change"]]
    icc = gen9b.icc_rows(recs)
    cats = categories_with_ci(recs)
    video_of = {r["caseId"]: r["cluster"] for r in recs}
    study, labels, hc_manifest = ppi9b.load_labeller_a()
    ppi = ppi9b.ppi_rows(study, labels, video_of, resamples=RESAMPLES, seed=SEED, verify=RESAMPLES == 10_000)
    rep = repeats9b.repeats_bundle(recs, committed, resamples=RESAMPLES, seed=SEED)
    sample_file = packet9b.PACKET_DIR / "sample.json"
    packet = packet9b.aggregate_description(study, C.load_json(sample_file), labels) if sample_file.exists() else None
    ctx = {"ts": ts, "commit": commit or git("rev-parse", "--short", "HEAD"), "cluster": cluster, "icc": icc, "categories": cats, "ppi": ppi, "repeats": rep, "packet": packet}
    C.write_csv(out / "cluster_comparisons.csv", cluster)
    if changes:
        C.write_csv(out / "significance_changes.csv", changes)
    else:
        (out / "significance_changes.csv").write_text("no comparison changes significance\n")
    C.write_csv(out / "icc.csv", icc)
    C.write_csv(out / "per_category.csv", cats)
    C.write_csv(out / "ppi_video.csv", ppi)
    for name, rows in (("repeats_per_config.csv", rep and rep["per_config"]), ("repeats_other_metrics.csv", rep and rep["per_config_other_metrics"]), ("repeats_differences.csv", rep and rep["differences"]),
                       ("repeats_run_verdicts.csv", rep and rep["verdicts"]), ("repeats_conclusions.csv", rep and rep["conclusions"])):
        if rows:
            C.write_csv(out / name, rows)
        else:
            (out / name).write_text("repeat runs not available\n")
    (out / "packet_sample.json").write_text(json.dumps(packet, indent=1) + "\n" if packet else "null\n")
    summary = {"comparisons": len(cluster), "significant_published": sum(r["orig_significant"] for r in cluster), "significant_video_level": sum(r["cluster_significant"] for r in cluster),
               "significance_changes": len(changes), "flags": {x["claim"]: x["verdict"] for x in report9b.flags(ctx)}, "headline": report9b.headline(ctx),
               "repeat_runs": rep["n_runs"] if rep else 0}
    (out / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    (out / "STATS-9B.md").write_text(report9b.build(ctx))
    return {"summary": summary, "ctx": ctx, "archive": arc, "hc_manifest": hc_manifest, "labels": labels, "repeats": rep}


def inputs(info: dict) -> dict:
    sha = C.sha256_file
    files = {str(p.relative_to(REPO)): sha(p) for p in (C.RUN_4B / "comparisons.csv", C.RUN_4B / "manifest.json", C.HC_RUN / "ppi.csv", C.HC_RUN / "manifest.json")}
    priv = {n: sha(C.HC_PRIVATE / n) for n in ("key.json", "capture.json", "judge_records.json", "nugget_weights.json", "items.json")}
    out = {"files": files, "archive_goal_4b": {"path": info["archive"]["path"], "sha256": info["archive"]["sha256"]},
           "labeller_A": {"file": info["labels"]["A"]["file"], "sha256": info["labels"]["A"]["sha256"], "complete_items": info["labels"]["A"]["complete"]}, "private_study_files_sha256": priv}
    if info["repeats"]:
        out["repeat_inputs"] = {"repeat-inputs.json": sha(HERE / "repeat-inputs.json"), "archive": info["repeats"]["spec"]["archive"]}
    pk = packet9b.PACKET_DIR
    if (pk / "key.json").exists():
        out["packet_B"] = {"sample_json_sha256": sha(pk / "sample.json"), "page_sha256": C.load_json(pk / "key.json")["pageSha256"], "page_data_sha256": C.load_json(pk / "key.json")["pageDataSha256"]}
    return out


def freeze_check() -> str:
    p = subprocess.run(["node", "eval/freeze.cjs", "--check"], cwd=REPO, capture_output=True, text=True, timeout=300)
    last = (p.stdout + p.stderr).strip().splitlines()[-1:] or [""]
    if p.returncode != 0:
        raise SystemExit("node eval/freeze.cjs --check failed: " + last[0])
    return last[0]


def write_manifest(out: Path, ts: str, info: dict, files: list[str], command: str, leak: dict, freeze: str) -> None:
    dirty = bool(git("status", "--porcelain", "--untracked-files=no", "--", "eval", ":!eval/results/stats-9b"))
    m = {"manifestVersion": 1, "goal": "stats-9b (stronger statistics for the generation ablation)", "status": "complete",
         "git": {"commit": git("rev-parse", "HEAD"), "branch": git("branch", "--show-current"), "dirty": dirty}, "command": command, "startedAt": ts,
         "seeds": {"bootstrap_and_permutation": SEED, "packet_draw": packet9b.PACKET_SEED}, "resamples": {"bootstrap": RESAMPLES, "sign_flip": f"exact up to 16 non-zero videos, {RESAMPLES} Monte Carlo draws otherwise",
                                                                                                  "two_level_bootstrap": RESAMPLES, "ppi_video_bootstrap": RESAMPLES},
         "freeze": freeze, "leakCheck": leak, "judge": "judge-v2.4 (claude-haiku-4-5-20251001, temperature 0), frozen",
         "inputs": inputs(info), "outputs": {n: C.sha256_file(out / n) for n in files}, "summary": info["summary"]}
    (out / "manifest.json").write_text(json.dumps(m, indent=1) + "\n")


def run_main(a) -> int:
    ts = a.ts or datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    if a.check:
        ref = Path(a.check).resolve()
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td) / ref.name
            recorded = json.loads((ref / "manifest.json").read_text())["git"]["commit"][:8]
            info = compute(tmp, ref.name, False, commit=recorded)
            bad = [n for n in OUTPUT_FILES if not (ref / n).exists() or (ref / n).read_bytes() != (tmp / n).read_bytes()]
            old = json.loads((ref / "manifest.json").read_text())
            for rel, h in old["inputs"]["files"].items():
                if C.sha256_file(REPO / rel) != h:
                    bad.append(f"input changed: {rel}")
            if old["inputs"]["archive_goal_4b"]["sha256"] != info["archive"]["sha256"] or old["inputs"]["labeller_A"]["sha256"] != info["labels"]["A"]["sha256"]:
                bad.append("input changed: archive or labeller A's export")
            if bad:
                print("outputs differ from a fresh run:\n  " + "\n  ".join(bad))
                return 1
        print(f"check: a fresh run reproduces every output of {ref.name} byte for byte, and every input still has its recorded sha256")
        return 0
    out = Path(a.out_root) / ts
    if out.exists():
        raise SystemExit(f"{out} exists; results are never overwritten")
    info = compute(out, ts, not a.no_freeze)
    freeze = "skipped (--no-freeze)" if a.no_freeze else freeze_check()
    leak = leak_check([out])
    write_manifest(out, ts, info, OUTPUT_FILES, "eval/stats-9b/run", leak, freeze)
    print(f"wrote {out}\nfreeze: {freeze}\nleak check: {leak}")
    print(json.dumps(info["summary"]["flags"], indent=1))
    return 0


def run_b(a) -> int:
    ts = a.ts or datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    study, labels, _ = ppi9b.load_labeller_a()
    key = C.load_json(packet9b.PACKET_DIR / "key.json")
    b = packet9b.load_b(Path(a.labels_b), key, study["key"])
    both = [i for i in sorted(labels["A"]["labels"]) if i in b["labels"]]
    # a packet export covers the 30 packet items only; an export from the full page covers every item (labeller B then labelled all of A's items)
    ids = both if b["page"] == "full" else [i for i in key["itemIds"] if i in both]
    if len(ids) < 5:
        raise SystemExit(f"only {len(ids)} items are finished by both labellers in {a.labels_b}: label more items first")
    sub = [i for i in key["itemIds"] if i in both]
    rows = packet9b.agreement_ab(study, {i: labels["A"]["labels"][i] for i in ids}, {i: b["labels"][i] for i in ids}, resamples=RESAMPLES)
    rows30 = packet9b.agreement_ab(study, {i: labels["A"]["labels"][i] for i in sub}, {i: b["labels"][i] for i in sub}, resamples=RESAMPLES)
    out = Path(a.out_root) / ts
    if out.exists():
        raise SystemExit(f"{out} exists; results are never overwritten")
    out.mkdir(parents=True)
    C.write_csv(out / "agreement_AB.csv", rows, packet9b.AGREE_COLS)
    C.write_csv(out / "agreement_AB_packet30.csv", rows30, packet9b.AGREE_COLS)
    fm = lambda r: f"{r['quantity']}: kappa {report9b.f(r['kappa'], 2)} [{report9b.f(r['kappa_lo'], 2)}, {report9b.f(r['kappa_hi'], 2)}], raw agreement {report9b.f(r['raw_agreement'], 2)} [{report9b.f(r['raw_lo'], 2)}, {report9b.f(r['raw_hi'], 2)}] ({r['n_units']} units, {r['n_cases']} cases)"  # noqa: E731
    ab, ab30 = [r for r in rows if r["pair"] == "human A vs human B" and r["scope"] == "all_items"], [r for r in rows30 if r["pair"] == "human A vs human B" and r["scope"] == "all_items"]
    jd = [r for r in rows if r["pair"].endswith("vs judge (same items)") and r["scope"] == "all_items"]
    where = ("labeller B labelled the full set on the same page as A (not the 30-item packet page), so every item that both finished is used" if b["page"] == "full"
             else "labeller B labelled the 30-item packet page")
    notes = ["# Human-human agreement (labeller A vs labeller B)", "", f"{len(ids)} items were finished by both labellers (B's export `{b['file']}`, sha256 `{b['sha256']}`; {where}). Case-bootstrap intervals, 10,000 resamples, seed 20261214.", "",
             "## A vs B", ""] + [f"- {fm(r)}" for r in ab] + ["", "## Each labeller against the judge on the same items", ""] + [f"- {r['pair']}: {fm(r)}" for r in jd] + ["",
             f"## The 30 packet items only ({len(sub)} finished by both; the draw planned before B labelled)", ""] + [f"- {fm(r)}" for r in ab30] + ["",
             "The 30-item subset is a consistency check on the planned design; the full set is the estimate to cite. Read kappa with the width of the interval.", ""]
    (out / "NOTES-B.md").write_text("\n".join(notes))
    leak = leak_check([out])
    info = {"summary": {"items_both_finished": len(ids), "packet_items_both_finished": len(sub), "b_page": b["page"]}, "archive": C.ensure_archive_4b(), "labels": labels, "repeats": None}
    write_manifest(out, ts, {**info, "repeats": None}, B_OUTPUT_FILES, f"eval/stats-9b/run-b {Path(a.labels_b).name}", leak, "not run (agreement only)")
    m = json.loads((out / "manifest.json").read_text())
    m["labeller_B_export"] = {"file": b["file"], "sha256": b["sha256"], "complete": b["complete"], "page": b["page"]}
    (out / "manifest.json").write_text(json.dumps(m, indent=1) + "\n")
    print(f"wrote {out}\n" + "\n".join(fm(r) for r in ab))
    return 0


def run_packet(a) -> int:
    if (packet9b.PACKET_DIR / "key.json").exists() and not a.force:
        print(f"packet exists in {packet9b.PACKET_DIR}; pass --force to rebuild (B's earlier export would no longer match)")
        return 1
    study, labels, _ = ppi9b.load_labeller_a()
    info = packet9b.build(study, labels)
    print(json.dumps({k: v for k, v in info.items() if k != "sample"}, indent=1))
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    m = sub.add_parser("main")
    for p in (m, ap):
        p.add_argument("--check", metavar="RUN_DIR")
        p.add_argument("--out-root", default=str(OUT_ROOT))
        p.add_argument("--ts", default=None)
        p.add_argument("--no-freeze", action="store_true")
    b = sub.add_parser("b")
    b.add_argument("labels_b")
    b.add_argument("--out-root", default=str(OUT_ROOT))
    b.add_argument("--ts", default=None)
    pk = sub.add_parser("packet")
    pk.add_argument("--force", action="store_true")
    a = ap.parse_args(argv)
    return {"b": run_b, "packet": run_packet}.get(a.cmd, run_main)(a)


if __name__ == "__main__":
    sys.exit(main())
