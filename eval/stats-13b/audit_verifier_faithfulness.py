#!/usr/bin/env python3
"""Goal 13B follow-up: where does the no-verifier faithfulness gap come from? Reads the saved replay items (archived outside git) and the saved
score records; reruns nothing. Prints markdown with counts and means only (no answer text).

    python3 -B eval/stats-13b/audit_verifier_faithfulness.py ARCHIVE_DIR > eval/results/audit-v3/verifier-faithfulness.md

ARCHIVE_DIR is the extracted generation_v3_per_item.tar.gz (it holds eval/results/generation-v3/* and generation-v3-judge/*).
"""
from __future__ import annotations

import collections
import glob
import gzip
import json
import random
import statistics as st
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
ANALYSIS = REPO / "eval/results/generation-v3/20261222T0654Z-analysis"
SEED, BOOT, FLIP = 20261218, 2000, 10000


def load(arch: Path):
    gens = sorted(glob.glob(str(arch / "eval/results/generation-v3/*/")))
    data = {}
    for ri, d in enumerate(gens, 1):
        for f in glob.glob(d.rstrip("/") + "/items/*.json"):
            r = json.load(open(f))["result"]
            data[(ri, r["caseId"], r["config"])] = r
    rec = {}
    for line in gzip.open(ANALYSIS / "records.jsonl.gz", "rt"):
        r = json.loads(line)
        if r["cohort"] == "new":
            rec[(r["replay"], r["caseId"], r["config"])] = r
    judge = {}
    for ri, d in enumerate(sorted(glob.glob(str(arch / "eval/results/generation-v3-judge/*/"))), 1):
        for f in glob.glob(d.rstrip("/") + "/items/*.json"):
            j = json.load(open(f))
            judge[(ri, j["result"]["caseId"], j["result"]["config"])] = j["savedAt"]
    return data, rec, judge


def pair_class(a: dict, b: dict) -> str:
    if a["trace"].get("verifierPassed") is False:
        return "E  the verifier rejected the full draft"
    same_text = a["answer"] == b["answer"]
    same_cit = json.dumps(a["citations"], sort_keys=True) == json.dumps(b["citations"], sort_keys=True)
    if same_text and same_cit:
        return "A  identical final text and citations"
    if same_text:
        return "B  identical final text, different citations"
    if a["trace"].get("finalizationMode") != b["trace"].get("finalizationMode"):
        return "D  different text, different finalization mode"
    return "C  different text, same finalization mode (the draft is an independent model sample)"


def boot(per_video: dict) -> tuple:
    vids = list(per_video)
    flat = lambda vs: [x for v in vs for x in per_video[v]]  # noqa: E731
    rng = random.Random(SEED)
    bs = sorted(st.mean(flat([rng.choice(vids) for _ in vids])) for _ in range(BOOT))
    vm = [st.mean(per_video[v]) for v in vids]
    obs, rng2, ge = abs(st.mean(vm)), random.Random(SEED), 0
    for _ in range(FLIP):
        ge += abs(st.mean([m if rng2.random() < 0.5 else -m for m in vm])) >= obs - 1e-12
    return st.mean(flat(vids)), bs[int(0.025 * BOOT)], bs[int(0.975 * BOOT)], (ge + 1) / (FLIP + 1), len(vids)


def main(arch: Path) -> None:
    data, rec, judge = load(arch)
    cases = sorted({k[1] for k in data})
    clus = {k[1]: r["cluster"] for k, r in rec.items()}
    out = ["# Where the no-verifier faithfulness gap comes from (Goal 13B follow-up, saved files only, nothing rerun)", ""]
    both = lambda rp, c: (rec.get((rp, c, "full")), rec.get((rp, c, "no_verifier")))  # noqa: E731
    tot = collections.defaultdict(lambda: [0, 0, 0.0, 0])
    allsum, alln = 0.0, 0
    for rp in (1, 2, 3):
        for c in cases:
            a, b = data[(rp, c, "full")], data[(rp, c, "no_verifier")]
            k = pair_class(a, b)
            t = tot[k]
            t[0] += 1
            ra, rb = both(rp, c)
            if ra and rb and ra["faithfulness"] is not None and rb["faithfulness"] is not None:
                d = rb["faithfulness"] - ra["faithfulness"]
                t[1] += 1
                t[2] += d
                t[3] += d != 0
                allsum += d
                alln += 1
    out += ["## 1. Pairs by what the verifier could have changed (3 replays x 234 cases = 702 pairs)", "",
            f"Mean faithfulness difference (no verifier minus full), item pairs scored on both: {allsum / alln:+.4f} over {alln} pairs.", "",
            "| pair class | pairs | scored on both | mean difference | pairs with a non-zero difference | share of the summed gap |", "|---|---|---|---|---|---|"]
    for k, t in sorted(tot.items()):
        out.append(f"| {k} | {t[0]} | {t[1]} | {t[2] / t[1] if t[1] else float('nan'):+.4f} | {t[3]} | {t[2] / allsum:.2f} |")
    # class A detail: which items
    detail = []
    for rp in (1, 2, 3):
        for c in cases:
            a, b = data[(rp, c, "full")], data[(rp, c, "no_verifier")]
            if pair_class(a, b).startswith("A"):
                ra, rb = both(rp, c)
                if ra and rb and ra["faithfulness"] is not None and rb["faithfulness"] is not None and ra["faithfulness"] != rb["faithfulness"]:
                    detail.append((rp, c[-4:], a["answerType"], ra["faithfulness"], rb["faithfulness"], judge.get((rp, c, "full"), "")[5:16], judge.get((rp, c, "no_verifier"), "")[5:16]))
    out += ["", "## 2. Identical final text and citations, different judged faithfulness (class A)", "",
            "Same retrieval, same text, same citations: the only thing that differs is the judge's call. Replay, case (last 4 digits), type, faithfulness full / no verifier, judge time (UTC) full / no verifier.", "",
            "| replay | case | type | full | no verifier | judged (full) | judged (no verifier) |", "|---|---|---|---|---|---|---|"]
    for r in detail:
        out.append(f"| {r[0]} | {r[1]} | {r[2]} | {r[3]:.3f} | {r[4]:.3f} | {r[5]} | {r[6]} |")
    out.append(f"\n{len(detail)} of {tot['A  identical final text and citations'][1]} scored identical pairs differ; {sum(1 for r in detail if r[4] > r[3])} in favour of no verifier, {sum(1 for r in detail if r[4] < r[3])} in favour of full.")
    # per replay
    def per_video(reps):
        o = {}
        for c in cases:
            d = [rb["faithfulness"] - ra["faithfulness"] for rp in reps for ra, rb in [both(rp, c)] if ra and rb and ra["faithfulness"] is not None and rb["faithfulness"] is not None]
            if d:
                o.setdefault(clus[c], []).append(st.mean(d))
        return o
    out += ["", "## 3. The gap by replay (video-level bootstrap, 2,000 resamples, seed 20261218; sign-flip 10,000; descriptive, not Holm-adjusted)", "",
            "| replays | videos | difference [95% CI] | sign-flip p |", "|---|---|---|---|"]
    for name, reps in (("1, 2 and 3", (1, 2, 3)), ("1 and 2", (1, 2)), ("3 only", (3,))):
        e, lo, hi, p, n = boot(per_video(reps))
        out.append(f"| {name} | {n} | {e:+.4f} [{lo:+.4f}, {hi:+.4f}] | {p:.4f} |")
    out += ["", "## 4. Other comparisons with full, by replay (mean paired faithfulness difference, item pairs scored on both)", "", "| configuration | replay 1 | replay 2 | replay 3 |", "|---|---|---|---|"]
    for cfg in ("no_verifier", "no_sufficiency_check", "transcript_only", "naive_rag"):
        cells = []
        for rp in (1, 2, 3):
            d = [rec[(rp, c, cfg)]["faithfulness"] - rec[(rp, c, "full")]["faithfulness"] for c in cases if (rp, c, cfg) in rec and (rp, c, "full") in rec and rec[(rp, c, cfg)]["faithfulness"] is not None and rec[(rp, c, "full")]["faithfulness"] is not None]
            cells.append(f"{st.mean(d):+.3f} (n={len(d)})")
        out.append(f"| {cfg} | " + " | ".join(cells) + " |")
    out += ["", "## 5. When each configuration of replay 3 was judged (UTC, 2026-12-22)", "", "| configuration | first item | last item |", "|---|---|---|"]
    tm = collections.defaultdict(list)
    for (rp, c, cfg), t in judge.items():
        if rp == 3:
            tm[cfg].append(t)
    for cfg, v in sorted(tm.items(), key=lambda kv: min(kv[1])):
        out.append(f"| {cfg} | {min(v)[11:19]} | {max(v)[11:19]} |")
    zeros = collections.Counter()
    for (rp, c, cfg), r in rec.items():
        if cfg in ("full", "no_verifier") and r["faithfulness"] == 0:
            zeros[(cfg, rp)] += 1
    out += ["", "Items with faithfulness exactly 0 (answered): " + "; ".join(f"{cfg} replay {rp}: {zeros[(cfg, rp)]}" for cfg in ("full", "no_verifier") for rp in (1, 2, 3)) + "."]
    print("\n".join(out))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
