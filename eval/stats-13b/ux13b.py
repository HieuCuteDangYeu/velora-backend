#!/usr/bin/env python3
"""Goal 13B step 4: analysis of the user-experience run (PREREG T4), from the saved result files only.

    python3 -B eval/stats-13b/ux13b.py analyze RUNDIR [--check]

RUNDIR holds `results.jsonl` (one line per question: timings in ms since the send, citations as reel and seconds, flags; no question or answer
text), `plan_meta.json` (case id, phase, answerable, boundary-flag, any-flag, gold range, video id), `load.jsonl` (host load samples) and optionally
`stages.json` (stage durations per question from Langfuse). Medians and p90 carry video-level percentile bootstrap intervals (2,000 resamples,
seed 20261218, PREREG); rates carry a Wilson interval on questions and a video bootstrap beside it.
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import statistics
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import common13b as C  # noqa: E402

import velora_stats as S  # noqa: E402

BOOT, SEED = 2_000, 20261218
STAGE_ORDER = ["guardrails", "router", "retrieval", "sufficiency", "draft", "verifier", "citations"]


def q(xs, p):
    return S._quantile(sorted(xs), p)


def boot_stat(rows, key, stat):
    vals = [(r["video"], r[key]) for r in rows if r.get(key) is not None]
    if not vals:
        return None
    r = S.cluster_bootstrap_stat([v for _, v in vals], [c for c, _ in vals], stat, resamples=BOOT, seed=SEED)
    return {"n": len(vals), "videos": r["units"], "estimate": r["estimate"], "lo": r["lo"], "hi": r["hi"]}


def boot_rate(rows, pred):
    if not rows:
        return None
    k = sum(1 for r in rows if pred(r))
    w = S.wilson_interval(k, len(rows))
    b = S.cluster_bootstrap_stat([1.0 if pred(r) else 0.0 for r in rows], [r["video"] for r in rows], lambda v: sum(v) / len(v), resamples=BOOT, seed=SEED)
    return {"n": len(rows), "k": k, "rate": k / len(rows), "wilson_lo": w["lo"], "wilson_hi": w["hi"], "video_boot_lo": b["lo"], "video_boot_hi": b["hi"], "videos": b["units"]}


def load_rows(run: Path) -> list[dict]:
    meta = {m["caseId"]: m for m in json.loads((run / "plan_meta.json").read_text())}
    kf = run / "classification.jsonl"
    kinds = {json.loads(l)["caseId"]: json.loads(l)["kind"] for l in kf.read_text().splitlines() if l.strip()} if kf.exists() else {}
    rows = []
    for line in (run / "results.jsonl").read_text().splitlines():
        if line.strip():
            r = json.loads(line)
            m = meta[r["caseId"]]
            rows.append({**r, "kind": kinds.get(r["caseId"]), "video": m["video"], "boundaryFlagged": m["boundaryFlagged"], "anyFlagged": m["anyFlagged"],
                         "goldStartSec": m.get("goldStartSec"), "goldEndSec": m.get("goldEndSec")})
    return rows


def latency_rows(rows: list[dict]) -> list[dict]:
    out = []
    groups = {"c1 all questions": [r for r in rows if r["phase"] == "c1"], "c1 answerable": [r for r in rows if r["phase"] == "c1" and r["answerable"]],
              "c1 unanswerable": [r for r in rows if r["phase"] == "c1" and not r["answerable"]], "c2 answerable (concurrency 2)": [r for r in rows if r["phase"] == "c2"]}
    for name, g in groups.items():
        done = [r for r in g if r.get("outcome") == "final"]
        for key, label in (("ackMs", "send acknowledged"), ("firstTokenMs", "first streamed answer text"), ("finalMs", "final answer"), ("firstCitationMs", "first citation")):
            ms = [dict(r, **{key: None if r.get(key) is None else r[key] / 1000}) for r in done]
            med = boot_stat(ms, key, lambda v: q(v, 0.5))
            p90 = boot_stat(ms, key, lambda v: q(v, 0.9))
            if med:
                out.append({"group": name, "measure": label, "questions": len(g), "completed": len(done), "n": med["n"], "videos": med["videos"], "median_s": med["estimate"], "median_lo": med["lo"],
                            "median_hi": med["hi"], "p90_s": p90["estimate"], "p90_lo": p90["lo"], "p90_hi": p90["hi"]})
    return out


def declined(r: dict) -> bool:
    return r["kind"] == "declined_no_evidence" if r.get("kind") else bool(r.get("abstained"))


def rate_rows(rows: list[dict]) -> list[dict]:
    out = []
    c1 = [r for r in rows if r["phase"] == "c1"]
    for name, g in (("c1 all", c1), ("c2", [r for r in rows if r["phase"] == "c2"])):
        out.append({"measure": f"answer completed ({name})", **(boot_rate(g, lambda r: r.get("outcome") == "final") or {})})
    un = [r for r in c1 if not r["answerable"] and r.get("outcome") == "final"]
    out.append({"measure": "unanswerable questions declined (abstained: no citation and refusal wording)", **(boot_rate(un, declined) or {})})
    an = [r for r in rows if r["answerable"] and r.get("outcome") == "final"]
    out.append({"measure": "answerable questions declined (should be 0)", **(boot_rate(an, declined) or {})})
    out.append({"measure": "answerable questions refused because the named Reel title did not match the shared Reel (\"not available in this conversation\")", **(boot_rate(an, lambda r: r.get("kind") == "reel_title_unmatched") or {})})
    out.append({"measure": "answerable questions with at least one citation", **(boot_rate(an, lambda r: (r.get("citationCount") or 0) > 0) or {})})
    timed = [r for r in an if r.get("goldStartSec") is not None]  # only cases with a gold moment can have a citation overlap
    denominators = (("all timed answerable (as pre-registered)", timed), ("without the range-boundary-flagged cases", [r for r in timed if not r["boundaryFlagged"]]),
                    ("without all owner-flagged cases", [r for r in timed if not r["anyFlagged"]]))
    for label, g in denominators:
        out.append({"measure": f"first citation overlaps the gold moment, PREREG lenient rule ({label})", **(boot_rate(g, lambda r: bool(r.get("firstCitationLenientHit"))) or {})})
        out.append({"measure": f"first citation overlaps the gold moment, IoU > 0 ({label})", **(boot_rate(g, lambda r: (r.get("firstCitationIou") or 0) > 0) or {})})
    cc = [r.get("citationCount") for r in an if r.get("citationCount") is not None]
    out.append({"measure": "citations per answerable answer, median (descriptive)", "n": len(cc), "rate": statistics.median(cc) if cc else None})
    return out


def load_summary(run: Path) -> dict:
    f = run / "load.jsonl"
    if not f.exists():
        return {}
    xs = [json.loads(l) for l in f.read_text().splitlines() if l.strip()]
    pick = lambda k: [x[k] for x in xs if x.get(k) is not None]
    return {"samples": len(xs), "homelab_load1_median": statistics.median(pick("homelabLoad1")) if pick("homelabLoad1") else None, "homelab_load1_max": max(pick("homelabLoad1")) if pick("homelabLoad1") else None,
            "laptop_load1_median": statistics.median(pick("laptopLoad1")) if pick("laptopLoad1") else None, "laptop_load1_max": max(pick("laptopLoad1")) if pick("laptopLoad1") else None,
            "laptop_cpus": xs[0].get("laptopCpus") if xs else None, "first_sample": xs[0]["at"] if xs else None, "last_sample": xs[-1]["at"] if xs else None}


def stage_rows(run: Path, rows: list[dict]) -> list[dict]:
    f = run / "stages.json"
    if not f.exists():
        return []
    st = json.loads(f.read_text())
    out = []
    vids = {r["caseId"]: r["video"] for r in rows}
    for name in STAGE_ORDER:
        pts = [{"video": vids[c], "v": v[name]} for c, v in st.items() if c in vids and v.get(name) is not None]
        if not pts:
            out.append({"stage": name, "n": 0})
            continue
        med = boot_stat(pts, "v", lambda x: q(x, 0.5))
        p90 = boot_stat(pts, "v", lambda x: q(x, 0.9))
        out.append({"stage": name, "n": med["n"], "videos": med["videos"], "median_s": med["estimate"], "median_lo": med["lo"], "median_hi": med["hi"], "p90_s": p90["estimate"], "p90_lo": p90["lo"], "p90_hi": p90["hi"]})
    return out


def write_csv(path: Path, rows: list[dict]) -> None:
    fields = list(dict.fromkeys(k for r in rows for k in r)) if rows else []
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)


def cmd_analyze(run: Path, check: bool) -> None:
    rows = load_rows(run)
    out = run / "_check" if check else run
    out.mkdir(exist_ok=True)
    lat, rates, stages = latency_rows(rows), rate_rows(rows), stage_rows(run, rows)
    write_csv(out / "latency.csv", lat)
    write_csv(out / "rates.csv", rates)
    write_csv(out / "stages.csv", stages)
    per = [{k: r.get(k) for k in ("caseId", "phase", "answerable", "answerType", "video", "outcome", "ackMs", "firstTokenMs", "finalMs", "firstCitationMs", "citationCount", "abstained", "refusalWording", "streamedTokens",
                                  "answerChars", "firstCitationSameReel", "firstCitationOverlapSec", "firstCitationIou", "firstCitationLenientHit", "boundaryFlagged", "anyFlagged", "failure", "error")} for r in rows]
    write_csv(out / "per_question.csv", per)
    summary = {"questions": len(rows), "by_phase": {p: sum(1 for r in rows if r["phase"] == p) for p in ("c1", "c2")}, "outcomes": {o: sum(1 for r in rows if r.get("outcome") == o) for o in {r.get("outcome") for r in rows}},
               "load": load_summary(run), "bootstrap": {"resamples": BOOT, "seed": SEED}}
    (out / "summary.json").write_text(json.dumps(summary, indent=1, sort_keys=True))
    if check:
        bad = [f.name for f in sorted(out.glob("*")) if not (run / f.name).exists() or (run / f.name).read_bytes() != f.read_bytes()]
        for f in out.glob("*"):
            f.unlink()
        out.rmdir()
        if bad:
            raise SystemExit(f"outputs differ from the committed files: {bad}")
        print("ux analysis reproduces the committed outputs")
    else:
        print(json.dumps({"latency": lat[:4], "rates": rates[:6]}, indent=1, default=str)[:1800])


# The client's own refusal pattern missed the router's standard wording, so the answers (kept outside git) are classified once more with the rules below.
UNMATCHED = re.compile(r"not available in this conversation")
DECLINE = re.compile(r"(?:does not contain enough|do(?:es)? not have enough|not enough|insufficient|cannot|can.t|could not|couldn.t|unable to|no relevant|hasn.t been shared|I can only help with Velora|không thể|chưa đủ|không có thông tin|không tìm thấy)", re.I)


def cmd_classify(run: Path, answers: Path) -> None:
    out = []
    for line in answers.read_text().splitlines():
        a = json.loads(line)
        text = a.get("answer") or ""
        res = next((json.loads(l) for l in (run / "results.jsonl").read_text().splitlines() if json.loads(l)["caseId"] == a["caseId"]), {})
        kind = "reel_title_unmatched" if UNMATCHED.search(text) else "declined_no_evidence" if (res.get("citationCount") == 0 and DECLINE.search(text)) else "answered" if text else "no_answer"
        out.append({"caseId": a["caseId"], "kind": kind})
    (run / "classification.jsonl").write_text("".join(json.dumps(o) + "\n" for o in out))
    from collections import Counter
    print(Counter(o["kind"] for o in out))


def cmd_manifest(run: Path, started: str) -> None:
    """Run manifest (passes eval/lib/check-run.cjs). Question and answer text stay outside git (answers.jsonl, plan)."""
    run = run.resolve()
    outputs = sorted(str(f.relative_to(run)) for f in run.rglob("*") if f.is_file() and f.name != "manifest.json")
    n = len([l for l in (run / "results.jsonl").read_text().splitlines() if l.strip()])
    C.write_manifest(
        run, goal="ux-v3 (Goal 13B step 4: user experience through the public chat endpoint, PREREG T4)", command=f"node eval/stats-13b/ux13b.cjs run ...; python3 -B eval/stats-13b/ux13b_langfuse.py stages; python3 -B eval/stats-13b/ux13b.py classify|analyze {run.relative_to(C.REPO)}", started=started,
        flags={"endpoint": "https://velora-app.me (api gateway + socket.io, the path the phone app uses)", "concurrency": {"c1": 1, "c2": 2}, "questions": {"c1_answerable": 100, "c1_unanswerable": 20, "c2_answerable": 30},
               "timeoutMs": 120000, "pauseMs": 4000, "startedLocalTime": "2026-12-24 01:12 +07 (quiet hour)", "productionChange": "none during the run (Langfuse Cloud keys were set on ai-service before the run)",
               "timings": "ms since the send_message emit; the citation arrives inside the final message, so first citation time = final time of cited answers; first streamed text arrives within 100 ms of the final message (the answer is buffered until the verifier and citation steps finish)",
               "classification": "classification.jsonl re-classifies answers outside git: the client's refusal pattern missed the router's standard decline wording; the same rule is applied to every answer"},
        models={"answer": "production (Cloudflare Llama 3.3 70B draft, as deployed)", "stage_source": "Langfuse Cloud (jp), exported by ux13b_langfuse.py; read-only"},
        dataset_files=[run / "plan_meta.json"], inputs={"plan": "outside git (question text); plan_meta.json lists case id, video, flags and gold range", "langfuse_units": json.loads((run / "langfuse_units.json").read_text())["units_total"]},
        outputs=outputs, counts={"questions": n, "completed": sum(1 for l in (run / "results.jsonl").read_text().splitlines() if l.strip() and json.loads(l)["outcome"] == "final")})


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["analyze", "classify", "manifest"])
    ap.add_argument("--started")
    ap.add_argument("run", type=Path)
    ap.add_argument("--answers", type=Path)
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)
    if a.cmd == "classify":
        cmd_classify(a.run, a.answers)
    elif a.cmd == "manifest":
        cmd_manifest(a.run, a.started)
    else:
        cmd_analyze(a.run, a.check)
    return 0


if __name__ == "__main__":
    sys.exit(main())
