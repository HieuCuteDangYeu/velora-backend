#!/usr/bin/env python3
"""Human calibration of Judge v2.4: agreement, score bias, prediction-powered inference, ranking, disagreements.

One command, standard library only:

    python3 eval/human_calibration/analyze.py [--private-dir DIR] [--labels-dir DIR] [--out DIR]

Reads the exported label files (labels-A.json, labels-B.json, ...) and the private study files
(key.json, capture.json, judge_records.json, nugget_weights.json), writes agreement.csv, scores_by_config.csv, ppi.csv,
ranking.csv, disagreements.csv, manifest.json and NOTES.md. Only aggregates and ids are written; a leak check refuses to finish
if any held-out question, answer, claim or key-point text appears in an output file.

Definitions (Judge v2.4, eval/judge_v2/settings.json): claim faithfulness = supported / claims; nugget recall = sum(weight x credit) /
sum(weight) with credit present 1, partial 0.5, absent 0 and weight vital 2, okay 1; combined = mean of the parts that exist; an answer
that abstained scores 0 on everything; pass = combined >= 0.7. All intervals are 95% percentile bootstraps that resample whole cases
(20 clusters, the five configurations of a case stay together).
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
sys.path.insert(0, str(REPO / "eval" / "stats"))
import velora_stats as vs  # noqa: E402

CREDIT = {"present": 1.0, "partial": 0.5, "absent": 0.0}
WEIGHT = {"vital": 2.0, "okay": 1.0}
PASS_AT = 0.7
CONFIG_ORDER = ["full", "no_verifier", "no_sufficiency_check", "transcript_only", "naive_rag"]
LEVELS = ["absent", "partial", "present"]
RESAMPLES = 2000
SEED = 20261214


# ----------------------------------------------------------------------------------------------- inputs

def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf8"))


def load_study(private_dir: Path) -> dict:
    key = load_json(private_dir / "key.json")
    return {
        "key": key,
        "capture": load_json(private_dir / "capture.json"),
        "judge": load_json(private_dir / "judge_records.json"),
        "weights": load_json(private_dir / "nugget_weights.json"),
    }


def load_labels(labels_dir, key: dict, *, allow_page_mismatch: bool = False) -> dict[str, dict]:
    """labeller id -> {"file", "sha256", "labels": {itemId: label}, "complete", "items", "ignored"}; only complete items are kept.
    When one labeller has several exports (a browser renames repeated downloads, "labels-A (1).json"), the newest by `exportedAt` is used
    and the others are listed under "ignored"."""
    found: dict[str, list[tuple[str, Path, dict]]] = {}
    dirs = [Path(d) for d in (labels_dir if isinstance(labels_dir, (list, tuple)) else [labels_dir])]
    for path in sorted(p for d in dirs if d.is_dir() for p in d.glob("*.json")):
        try:
            doc = load_json(path)
        except ValueError:
            continue
        if not isinstance(doc, dict):
            continue
        if doc.get("format") != "velora-human-calibration-labels-v1":
            continue
        if not allow_page_mismatch and key.get("pageDataSha256") and doc.get("pageDataSha256") != key["pageDataSha256"]:
            raise SystemExit(f"{path.name} was exported from a different page version than key.json (pageDataSha256 differs)")
        found.setdefault(str(doc["labeller"]), []).append((str(doc.get("exportedAt", "")), path, doc))
    out: dict[str, dict] = {}
    for who, versions in found.items():
        versions.sort(key=lambda v: (v[0], v[1].name))
        _, path, doc = versions[-1]
        done = {x["itemId"]: x for x in doc["labels"] if x.get("complete")}
        out[who] = {"file": path.name, "sha256": sha256_file(path), "labels": done, "complete": len(done), "items": len(doc["labels"]),
                    "ignored": [{"file": p.name, "sha256": sha256_file(p)} for _, p, _ in versions[:-1]]}
    return out


# ----------------------------------------------------------------------------------------------- scores

def recall_of(verdicts: dict[str, str], weights: list[dict]) -> float:
    total = sum(WEIGHT[n["importance"]] for n in weights)
    got = sum(WEIGHT[n["importance"]] * CREDIT[verdicts[n["id"]]] for n in weights)
    return got / total if total else 0.0


def combine(faith, recall):
    parts = [x for x in (faith, recall) if x is not None]
    return sum(parts) / len(parts) if parts else None


def human_item(label: dict, cap: dict, weights: list[dict]) -> dict:
    """Scores of one human-labelled item. An abstained or empty answer scores 0 everywhere, as in the judge's records."""
    claims = label["claims"]
    if cap["answered"] and len(claims) != len(cap["claims"]):
        raise SystemExit("a label file has a different number of claims than capture.json: wrong study files?")
    if not cap["answered"]:
        return {"faith": None, "recall": 0.0, "combined": 0.0, "acceptable": label["acceptable"] == "yes", "pass_scores": False,
                "claims": [], "nuggets": dict(label["nuggets"]), "answered": False}
    faith = (sum(1 for c in claims if c == "supported") / len(claims)) if claims else None
    recall = recall_of(label["nuggets"], weights)
    combined = combine(faith, recall)
    return {"faith": faith, "recall": recall, "combined": combined, "acceptable": label["acceptable"] == "yes",
            "pass_scores": combined is not None and combined >= PASS_AT, "claims": list(claims), "nuggets": dict(label["nuggets"]), "answered": True}


def judge_rerun_item(cap: dict, weights: list[dict]) -> dict:
    """What the captured (re-run) judge verdicts give for one item; used for claim- and nugget-level agreement."""
    if not cap["answered"]:
        return {"faith": None, "recall": 0.0, "combined": 0.0, "claims": [], "nuggets": {n["id"]: "absent" for n in weights}}
    claims = [c["verdict"] for c in cap["claims"]]
    verdicts = {n["id"]: n["verdict"] for n in cap["nuggets"]}
    faith = (sum(1 for c in claims if c == "supported") / len(claims)) if claims else None
    recall = recall_of(verdicts, weights)
    return {"faith": faith, "recall": recall, "combined": combine(faith, recall), "claims": claims, "nuggets": verdicts}


# ----------------------------------------------------------------------------------------------- statistics helpers

def _kappa(rows):
    r = vs.cohen_kappa([x[0] for x in rows], [x[1] for x in rows])
    return r["kappa"]


def _raw(rows):
    return sum(1 for x in rows if x[0] == x[1]) / len(rows)


def _wkappa(rows):
    return vs.weighted_kappa([x[0] for x in rows], [x[1] for x in rows], LEVELS)["kappa"]


def agreement_row(pair: str, quantity: str, scope: str, rows: list, clusters: list, kind: str = "cohen") -> dict:
    """rows: list of (rater1_label, rater2_label); clusters: the case of each row."""
    stat = _wkappa if kind == "linear-weighted" else _kappa
    if not rows:
        return {"pair": pair, "quantity": quantity, "scope": scope, "kind": kind, "n_units": 0, "n_cases": 0}
    k = vs.cluster_bootstrap_stat(rows, clusters, stat, resamples=RESAMPLES, seed=SEED)
    r = vs.cluster_bootstrap_stat(rows, clusters, _raw, resamples=RESAMPLES, seed=SEED)
    return {"pair": pair, "quantity": quantity, "scope": scope, "kind": kind, "n_units": len(rows), "n_cases": k["units"],
            "kappa": k["estimate"], "kappa_lo": k["lo"], "kappa_hi": k["hi"], "kappa_undefined_resamples": k["undefined"],
            "raw_agreement": r["estimate"], "raw_lo": r["lo"], "raw_hi": r["hi"]}


def fmt(x, digits=4):
    return "" if x is None else (f"{x:.{digits}f}" if isinstance(x, float) else str(x))


def write_csv(path: Path, rows: list[dict], columns: list[str]) -> None:
    with path.open("w", newline="", encoding="utf8") as f:
        w = csv.writer(f)
        w.writerow(columns)
        for r in rows:
            w.writerow([fmt(r.get(c)) for c in columns])


def mean(xs):
    return sum(xs) / len(xs) if xs else None


# ----------------------------------------------------------------------------------------------- the analysis

def run_analysis(study: dict, labels: dict[str, dict], juror_context: dict | None = None) -> dict:
    key, cap, jrec, wts = study["key"], study["capture"]["items"], study["judge"]["rows"], study["weights"]
    items = key["items"]
    by_item = {it["itemId"]: it for it in items}
    judge = {(r["config"], r["caseId"]): r for r in jrec}
    configs = [c for c in CONFIG_ORDER if any(it["config"] == c for it in items)] + sorted({it["config"] for it in items} - set(CONFIG_ORDER))
    sampled_cases = sorted({it["caseId"] for it in items})
    who = sorted(labels)
    H: dict[str, dict[str, dict]] = {w: {iid: human_item(lab, cap[iid], wts[by_item[iid]["caseId"]]) for iid, lab in labels[w]["labels"].items()} for w in who}
    R = {iid: judge_rerun_item(cap[iid], wts[by_item[iid]["caseId"]]) for iid in cap}
    out: dict = {"who": who, "configs": configs, "sampled_cases": len(sampled_cases)}

    def jv(iid):  # the frozen Goal 4b record of the item
        it = by_item[iid]
        return judge[(it["config"], it["caseId"])]

    # ---- agreement ----------------------------------------------------------------------------------
    agreement: list[dict] = []
    pairs = [(w, "judge") for w in who] + ([(who[0], who[1])] if len(who) >= 2 else [])
    for a, b in pairs:
        ids = [i for i in H[a] if b == "judge" or i in H[b]]
        label = f"human {a} vs judge" if b == "judge" else f"human {a} vs human {b}"
        for scope, keep in (("all_items", lambda i: True), ("answered_items", lambda i: cap[i]["answered"])):
            sel = [i for i in ids if keep(i)]
            cl = [by_item[i]["caseId"] for i in sel]
            if b == "judge":
                agreement.append(agreement_row(label, "answer acceptable (human yes/no) vs judge pass", scope, [(H[a][i]["acceptable"], bool(jv(i)["pass"])) for i in sel], cl))
                agreement.append(agreement_row(label, "pass derived from human scores (combined >= 0.7) vs judge pass", scope, [(H[a][i]["pass_scores"], bool(jv(i)["pass"])) for i in sel], cl))
            else:
                agreement.append(agreement_row(label, "answer acceptable (human yes/no)", scope, [(H[a][i]["acceptable"], H[b][i]["acceptable"]) for i in sel], cl))
                agreement.append(agreement_row(label, "pass derived from human scores (combined >= 0.7)", scope, [(H[a][i]["pass_scores"], H[b][i]["pass_scores"]) for i in sel], cl))
            crow, ccl, nrow, ncl = [], [], [], []
            for i in sel:
                other = R[i] if b == "judge" else H[b][i]
                for x, y in zip(H[a][i]["claims"], other["claims"]):
                    crow.append((x == "supported", y == "supported")); ccl.append(by_item[i]["caseId"])
                for nid, x in H[a][i]["nuggets"].items():
                    nrow.append((x, other["nuggets"][nid])); ncl.append(by_item[i]["caseId"])
            agreement.append(agreement_row(label, "claim support (supported / not supported)", scope, crow, ccl))
            agreement.append(agreement_row(label, "nugget presence (absent < partial < present)", scope, nrow, ncl, kind="linear-weighted"))
    # the judge against itself: re-run (labels were made on the re-run's claim split) vs the frozen Goal 4b record
    rr_rows = [((R[i]["combined"] is not None and R[i]["combined"] >= PASS_AT), bool(jv(i)["pass"])) for i in R]
    agreement.append(agreement_row("judge re-run vs frozen record", "pass (combined >= 0.7)", "all_items", rr_rows, [by_item[i]["caseId"] for i in R]))
    if juror_context:
        agreement.append(juror_context)
    out["agreement"] = agreement

    # ---- human scores per labeller and the consensus of several --------------------------------------
    sources = list(who)
    S: dict[str, dict[str, dict]] = {w: H[w] for w in who}
    if len(who) >= 2:
        common = set.intersection(*[set(H[w]) for w in who])
        cons = {}
        for iid in common:
            def m(k):
                vals = [H[w][iid][k] for w in who if H[w][iid][k] is not None]
                return sum(vals) / len(vals) if vals else None
            cons[iid] = {"faith": m("faith"), "recall": m("recall"), "combined": m("combined"), "acceptable": mean([float(H[w][iid]["acceptable"]) for w in who])}
        S["mean of labellers"] = cons
        sources.append("mean of labellers")
    out["sources"] = sources

    def hval(src, iid, metric):
        h = S[src].get(iid)
        if h is None:
            return None
        if metric == "pass":
            return float(h["acceptable"]) if not isinstance(h["acceptable"], bool) else float(h["acceptable"])
        return h[{"faithfulness": "faith", "nugget_recall": "recall", "combined": "combined"}[metric]]

    def jval(iid_or_rec, metric):
        r = iid_or_rec
        if metric == "pass":
            return None if r["pass"] is None else float(bool(r["pass"]))
        return r[{"faithfulness": "faithfulness", "nugget_recall": "nuggetRecall", "combined": "combined"}[metric]]

    metrics = ["combined", "nugget_recall", "faithfulness", "pass"]
    scores: list[dict] = []
    for src in sources:
        for cfg in configs + ["all configs"]:
            ids = [i for i in S[src] if cfg == "all configs" or by_item[i]["config"] == cfg]
            row = {"human": src, "config": cfg, "n_items": len(ids)}
            for metric in metrics:
                pairs_ = [(hval(src, i, metric), jval(jv(i), metric), by_item[i]["caseId"]) for i in ids]
                pairs_ = [p for p in pairs_ if p[0] is not None and p[1] is not None]
                row[f"n_{metric}"] = len(pairs_)
                if len(pairs_) < 2:
                    continue
                h_, j_, c_ = [p[0] for p in pairs_], [p[1] for p in pairs_], [p[2] for p in pairs_]
                bias = vs.paired_bootstrap_ci(j_, h_, clusters=c_, resamples=RESAMPLES, seed=SEED)
                row[f"human_{metric}"], row[f"judge_{metric}"] = mean(h_), mean(j_)
                row[f"bias_{metric}"], row[f"bias_{metric}_lo"], row[f"bias_{metric}_hi"] = bias["diff"], bias["lo"], bias["hi"]
                if metric == "combined":
                    sp = vs.cluster_bootstrap_stat(list(zip(h_, j_)), c_, lambda rs: vs.spearman_rho([r[0] for r in rs], [r[1] for r in rs]), resamples=RESAMPLES, seed=SEED)
                    row["spearman_combined"], row["spearman_lo"], row["spearman_hi"] = sp["estimate"], sp["lo"], sp["hi"]
            scores.append(row)
    out["scores"] = scores

    # ---- prediction-powered inference ---------------------------------------------------------------
    ppi: list[dict] = []
    all68 = {cfg: {r["caseId"]: r for r in jrec if r["config"] == cfg} for cfg in configs}

    def ppi_row(src, metric, label, f_all, y, f_lab):
        base = {"human": src, "metric": metric, "target": label, "n_unlabelled": len(f_all), "n_labelled": len(y)}
        if len(f_all) < 2 or len(y) < 2:
            return {**base, "note": "too few items"}
        r = vs.ppi_mean(f_all, y, f_lab)
        z = vs.NormalDist().inv_cdf(0.975)
        def sd(xs):
            m = mean(xs)
            return math.sqrt(sum((x - m) ** 2 for x in xs) / (len(xs) - 1))
        h_se, j_se = sd(y) / math.sqrt(len(y)), sd(f_all) / math.sqrt(len(f_all))
        return {**base, "judge_mean_all": r["judge_mean_all"], "rectifier_human_minus_judge": r["rectifier"], "ppi_estimate": r["estimate"], "ppi_se": r["se"],
                "ppi_lo": r["lo"], "ppi_hi": r["hi"], "human_only_mean": mean(y), "human_only_lo": mean(y) - z * h_se, "human_only_hi": mean(y) + z * h_se,
                "judge_mean_on_labelled": mean(f_lab), "judge_only_lo": r["judge_mean_all"] - z * j_se, "judge_only_hi": r["judge_mean_all"] + z * j_se}

    for src in sources:
        labelled_cases = {by_item[i]["caseId"] for i in S[src]}
        for metric in metrics:
            for cfg in configs:
                f_all = [v for v in (jval(r, metric) for r in all68[cfg].values()) if v is not None]
                ys, fs = [], []
                for i in S[src]:
                    if by_item[i]["config"] != cfg:
                        continue
                    y, f = hval(src, i, metric), jval(jv(i), metric)
                    if y is not None and f is not None:
                        ys.append(y); fs.append(f)
                ppi.append(ppi_row(src, metric, cfg, f_all, ys, fs))
        for metric in ("combined", "pass"):
            for cfg in [c for c in configs if c != "full"] if "full" in configs else []:
                d_all = []
                for case in all68["full"]:
                    a, b = jval(all68["full"][case], metric), jval(all68[cfg].get(case, {"pass": None, "combined": None, "faithfulness": None, "nuggetRecall": None}), metric)
                    if a is not None and b is not None:
                        d_all.append(a - b)
                ys, fs = [], []
                for case in labelled_cases:
                    idf = next((i for i in S[src] if by_item[i]["caseId"] == case and by_item[i]["config"] == "full"), None)
                    idc = next((i for i in S[src] if by_item[i]["caseId"] == case and by_item[i]["config"] == cfg), None)
                    if idf is None or idc is None:
                        continue
                    yf, yc = hval(src, idf, metric), hval(src, idc, metric)
                    ff, fc = jval(jv(idf), metric), jval(jv(idc), metric)
                    if None in (yf, yc, ff, fc):
                        continue
                    ys.append(yf - yc); fs.append(ff - fc)
                ppi.append(ppi_row(src, metric, f"full minus {cfg}", d_all, ys, fs))
    out["ppi"] = ppi

    # ---- ranking of the configurations --------------------------------------------------------------
    ranking: list[dict] = []
    for src in sources:
        cases = sorted({by_item[i]["caseId"] for i in S[src]})
        full_cases = [c for c in cases if all(any(by_item[i]["caseId"] == c and by_item[i]["config"] == cfg for i in S[src]) for cfg in configs)]
        per_cfg = {}
        for cfg in configs:
            h_, j_, ca = [], [], []
            for c in full_cases:
                i = next(i for i in S[src] if by_item[i]["caseId"] == c and by_item[i]["config"] == cfg)
                if hval(src, i, "combined") is None or jv(i)["combined"] is None:
                    continue
                h_.append(hval(src, i, "combined")); j_.append(jv(i)["combined"]); ca.append(c)
            per_cfg[cfg] = (h_, j_, ca)
        hm = {c: mean(per_cfg[c][0]) for c in configs}
        jm = {c: mean(per_cfg[c][1]) for c in configs}
        j68 = {c: mean([r["combined"] for r in all68[c].values() if r["combined"] is not None]) for c in configs}
        rank = lambda d: {c: 1 + sum(1 for o in d if d[o] > d[c]) for c in d}
        hr, jr = rank(hm), rank(jm)
        for c in configs:
            ranking.append({"human": src, "kind": "config", "item": c, "n_cases": len(per_cfg[c][0]), "human_combined": hm[c], "judge_combined_same_cases": jm[c],
                            "judge_combined_all_68": j68[c], "human_rank": hr[c], "judge_rank": jr[c]})
        tau = vs.kendall_tau_b([hm[c] for c in configs], [jm[c] for c in configs])
        ranking.append({"human": src, "kind": "kendall_tau_b", "item": "human vs judge ordering of the configurations", "n_cases": len(full_cases), "tau": tau["tau"],
                        "concordant_pairs": tau["concordant"], "discordant_pairs": tau["discordant"]})
        same = 0; total = 0
        for ai in range(len(configs)):
            for bi in range(ai + 1, len(configs)):
                a, b = configs[ai], configs[bi]
                ha, hb = per_cfg[a], per_cfg[b]
                cl = ha[2]
                if ha[2] != hb[2] or len(cl) < 2:
                    continue
                hd = vs.paired_bootstrap_ci(ha[0], hb[0], clusters=cl, resamples=RESAMPLES, seed=SEED)
                jd = mean([x - y for x, y in zip(ha[1], hb[1])])
                sg = lambda v: (v > 0) - (v < 0)
                same += int(sg(hd["diff"]) == sg(jd)); total += 1
                ranking.append({"human": src, "kind": "pair", "item": f"{a} minus {b}", "n_cases": len(cl), "human_diff": hd["diff"], "human_lo": hd["lo"], "human_hi": hd["hi"],
                                "judge_diff": jd, "same_sign": sg(hd["diff"]) == sg(jd), "human_excludes_zero": hd["lo"] > 0 or hd["hi"] < 0})
        ranking.append({"human": src, "kind": "pairs_same_sign", "item": "pairwise differences with the same sign for human and judge", "n_cases": len(full_cases),
                        "same_sign_pairs": same, "pairs": total})
    out["ranking"] = ranking

    # ---- disagreements ------------------------------------------------------------------------------
    dis: list[dict] = []
    for w in who:
        for iid, h in H[w].items():
            j = jv(iid)
            if h["acceptable"] == bool(j["pass"]):
                continue
            lab = labels[w]["labels"][iid]
            if lab.get("claimSplitWrong"):
                tag = "claim-split problem"
            elif lab.get("citationWindowWrong"):
                tag = "citation-window problem"
            elif j["pass"] and not h["acceptable"]:
                tag = "judge too lenient"
            else:
                tag = "judge too strict"
            it = by_item[iid]
            dis.append({"labeller": w, "item": iid, "config": it["config"], "case": it["caseId"], "category": it["category"], "judge_pass": bool(j["pass"]),
                        "judge_combined": j["combined"], "human_acceptable": h["acceptable"], "human_combined": h["combined"], "tag": tag,
                        "flag_claim_split": bool(lab.get("claimSplitWrong")), "flag_citation_window": bool(lab.get("citationWindowWrong"))})
    out["disagreements"] = dis
    return out


# ----------------------------------------------------------------------------------------------- outputs

AGREE_COLS = ["pair", "quantity", "scope", "kind", "n_units", "n_cases", "kappa", "kappa_lo", "kappa_hi", "kappa_undefined_resamples", "raw_agreement", "raw_lo", "raw_hi", "note"]
SCORE_COLS = ["human", "config", "n_items"]
for _m in ("combined", "nugget_recall", "faithfulness", "pass"):
    SCORE_COLS += [f"n_{_m}", f"human_{_m}", f"judge_{_m}", f"bias_{_m}", f"bias_{_m}_lo", f"bias_{_m}_hi"]
SCORE_COLS += ["spearman_combined", "spearman_lo", "spearman_hi"]
PPI_COLS = ["human", "metric", "target", "n_unlabelled", "n_labelled", "judge_mean_all", "rectifier_human_minus_judge", "ppi_estimate", "ppi_se", "ppi_lo", "ppi_hi",
            "human_only_mean", "human_only_lo", "human_only_hi", "judge_only_lo", "judge_only_hi", "judge_mean_on_labelled", "note"]
RANK_COLS = ["human", "kind", "item", "n_cases", "human_combined", "judge_combined_same_cases", "judge_combined_all_68", "human_rank", "judge_rank", "tau", "concordant_pairs",
             "discordant_pairs", "human_diff", "human_lo", "human_hi", "judge_diff", "same_sign", "human_excludes_zero", "same_sign_pairs", "pairs"]
DIS_COLS = ["labeller", "item", "config", "case", "category", "judge_pass", "judge_combined", "human_acceptable", "human_combined", "tag", "flag_claim_split", "flag_citation_window"]


def leak_check(out_dir: Path, private_dir: Path) -> int:
    """Refuses to finish when any held-out text (question, answer, claim, key point) of the study is inside an output file."""
    secrets: list[str] = []
    items_file = private_dir / "items.json"
    if items_file.exists():
        for it in load_json(items_file)["items"]:
            secrets += [it["question"], it["answer"]] + it["claims"] + [n["text"] for n in it["nuggets"]]
    else:
        for rec in load_json(private_dir / "capture.json")["items"].values():
            secrets += [c["claim"] for c in rec.get("claims", [])]
    secrets = [s.strip() for s in secrets if len(s.strip()) >= 25]
    blob = "\n".join(p.read_text(encoding="utf8") for p in out_dir.iterdir() if p.is_file())
    hits = [s[:40] for s in secrets if s in blob]
    if hits:
        raise SystemExit(f"leak check failed: held-out text found in the outputs, e.g. {hits[0]!r}")
    return len(secrets)


def git(*args: str) -> str:
    try:
        return subprocess.check_output(["git", *args], cwd=REPO, text=True, stderr=subprocess.DEVNULL).strip()
    except Exception:  # noqa: BLE001
        return ""


def _display(path: Path) -> str:
    p = path.resolve()
    return str(p.relative_to(REPO)) if REPO in p.parents else p.name


def freeze_check() -> dict:
    """`node eval/freeze.cjs --check` at analysis time; the paper's freeze must hold when the numbers are produced."""
    try:
        p = subprocess.run(["node", "eval/freeze.cjs", "--check"], cwd=REPO, capture_output=True, text=True, timeout=300)
        lines = (p.stdout + p.stderr).strip().splitlines()
        return {"passed": p.returncode == 0, "last_line": lines[-1] if lines else ""}
    except Exception as e:  # noqa: BLE001
        return {"passed": None, "last_line": f"could not run: {e}"}


def juror_context_row(path: Path) -> dict | None:
    """The dev-100 Claude-vs-GPT juror agreement on pass/fail, copied from the Judge v2 jury summary (different data; no interval)."""
    if not path.exists():
        return None
    for entry in load_json(path).get("agreement", []):
        k = entry.get("kappa")
        if k:
            return {"pair": "Claude vs GPT juror (dev-100, context)", "quantity": "pass (combined >= 0.7)", "scope": "dev set, 100 cases", "kind": "cohen", "n_units": k["n"],
                    "kappa": k["kappa"], "raw_agreement": k["observed"], "note": f"from {_display(path)}; different data, no interval computed"}
    return None


def labeller_limitation(labels: dict) -> str:
    """The wording follows who actually labelled: one labeller is the author alone, two are the author and a classmate."""
    blind = "they did not see the configuration or any judge score, but the answers differ visibly in style"
    if len(labels) == 1:
        who = next(iter(labels))
        return (f"- There is one labeller ({who}), who is the author, not a domain expert, and who knows the system exists; {blind}. "
                "No second labeller was run, so there is no estimate of human-human agreement and the human side of every comparison is one person's judgement.")
    return f"- The labellers are the author and a classmate, not domain experts, and they know the system exists; {blind}."


def notes_text(res: dict, labels: dict, manifest: dict) -> str:
    who = res["who"]
    ag = {(r["pair"], r["quantity"], r["scope"]): r for r in res["agreement"]}
    def k(pair, q, scope="all_items"):
        r = ag.get((pair, q, scope))
        if not r or r.get("kappa") is None:
            return "not defined"
        return f"{r['kappa']:.2f} [{r['kappa_lo']:.2f}, {r['kappa_hi']:.2f}]" if r.get("kappa_lo") is not None else f"{r['kappa']:.2f}"
    lines = ["# Human calibration of Judge v2.4", "", f"Generated {manifest['generatedAt']} from commit `{manifest['git']['commit'][:8]}`. Numbers below are copied from the CSV files in this folder.", "", "## Method", "",
             f"{manifest['cases']} of the 68 judged held-out content cases were sampled (seed {manifest['seed']}, stratified by question category; {manifest['sceneCases']} are scene descriptions). For each case the saved answers of five configurations "
             "(full, naive_rag, no_verifier, no_sufficiency_check, transcript_only) were pooled and shuffled into 100 answers with the configuration and every judge score hidden. "
             "Each labeller marked, on the claim split and the frozen key points that Judge v2.4 itself produced, whether each claim is supported by the cited text, whether each key point is "
             "present, partial or absent, and whether the answer is acceptable. The claim split comes from re-running the pinned judge (claude-haiku-4-5-20251001, temperature 0) on these 100 answers, "
             "because the Goal 4b records keep counts only. Agreement is Cohen's kappa (linear-weighted for the three-level key points) with 95% bootstrap intervals that resample whole cases. "
             "Judge scores are corrected with prediction-powered inference: judge mean over all 68 cases plus the mean human-minus-judge difference on the labelled answers.", ""]
    lines += ["## Labellers", ""]
    for w in who:
        lines.append(f"- {w}: {labels[w]['complete']} of {labels[w]['items']} items complete (`{labels[w]['file']}`).")
    if len(who) < 2:
        lines.append("- **Human-human agreement is missing**: only one labeller finished, so there is no A-B row. All other tables use that one labeller.")
    lines += ["", "## Headline numbers", ""]
    for w in who:
        lines.append(f"- Human {w} vs judge, answer acceptable vs judge pass: kappa {k(f'human {w} vs judge', 'answer acceptable (human yes/no) vs judge pass')}; "
                     f"claim support: kappa {k(f'human {w} vs judge', 'claim support (supported / not supported)')}; "
                     f"key-point presence: weighted kappa {k(f'human {w} vs judge', 'nugget presence (absent < partial < present)')}.")
    if len(who) >= 2:
        lines.append(f"- Human {who[0]} vs human {who[1]}, answer acceptable: kappa {k(f'human {who[0]} vs human {who[1]}', 'answer acceptable (human yes/no)')}.")
    ctx = ag.get(("Claude vs GPT juror (dev-100, context)", "pass (combined >= 0.7)", "dev set, 100 cases"))
    if ctx:
        lines.append(f"- For context, two LLM jurors (Claude vs GPT) agreed on pass/fail with kappa {ctx['kappa']:.2f} on the 100 development cases.")
    rr = ag.get(("judge re-run vs frozen record", "pass (combined >= 0.7)", "all_items"))
    if rr and rr.get("kappa") is not None:
        lines.append(f"- The judge re-run used for the claim split reproduces the frozen pass/fail with kappa {rr['kappa']:.2f} (raw agreement {rr['raw_agreement']:.2f}); claim-level agreement is against the re-run, score-level numbers are against the frozen records.")
    top = [r for r in res["scores"] if r["config"] == "all configs"]
    for r in top:
        if r.get("bias_combined") is not None:
            lines.append(f"- Combined score, {r['human']}: human {r['human_combined']:.3f}, judge {r['judge_combined']:.3f}; judge minus human {r['bias_combined']:+.3f} [{r['bias_combined_lo']:+.3f}, {r['bias_combined_hi']:+.3f}]; Spearman {fmt(r.get('spearman_combined'), 2)}.")
    for r in res["ppi"]:
        if r["metric"] == "combined" and r["target"] == "full" and r.get("ppi_estimate") is not None:
            lines.append(f"- Full configuration, combined score ({r['human']}): judge {r['judge_mean_all']:.3f}, human-corrected {r['ppi_estimate']:.3f} [{r['ppi_lo']:.3f}, {r['ppi_hi']:.3f}].")
    for r in res["ranking"]:
        if r["kind"] == "kendall_tau_b" and r.get("tau") is not None:
            same = next((x for x in res["ranking"] if x["kind"] == "pairs_same_sign" and x["human"] == r["human"]), None)
            lines.append(f"- Ranking of the five configurations ({r['human']}): Kendall tau-b {r['tau']:.2f}; {same['same_sign_pairs']} of {same['pairs']} pairwise differences keep their sign." if same else f"- Ranking ({r['human']}): tau {r['tau']:.2f}.")
    from collections import Counter
    tags = Counter(d["tag"] for d in res["disagreements"])
    if res["disagreements"]:
        lines.append(f"- Pass/fail disagreements with the judge (all labellers together): {len(res['disagreements'])} (" + ", ".join(f"{n} {t}" for t, n in sorted(tags.items())) + ").")
    else:
        lines.append("- No pass/fail disagreements with the judge.")
    lines += ["", "## Limitations", "",
              "- Twenty cases (100 answers) from one held-out set; intervals are wide and the five configurations of a case are not independent, which is why the bootstrap resamples cases.",
              labeller_limitation(labels),
              "- Claim-level and key-point agreement is measured against a re-run of the judge on the same answers; the re-run matches the frozen run's claim count on part of the answers only (see `manifest.json`).",
              "- The held-out questions, answers and key points are kept outside git; this folder holds ids and aggregates only.",
              "- Several cases can come from the same video; the bootstrap treats cases as independent.", ""]
    return "\n".join(lines)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--private-dir", default=os.environ.get("HC_PRIVATE_DIR", str(Path.home() / "Documents/velora-eval-archives/human-calibration")))
    ap.add_argument("--labels-dir", help="default: <private-dir>/labels and ~/Downloads (any labels-*.json exported by the page; the newest export per labeller wins)")
    ap.add_argument("--out", help="default: eval/results/human-calibration/<timestamp>")
    ap.add_argument("--sample", default=str(REPO / "eval/results/human-calibration/sample.json"))
    ap.add_argument("--juror-summary", default=str(REPO / "eval/results/judge-v2-jury/20261208T102413Z/summary.json"))
    ap.add_argument("--allow-page-mismatch", action="store_true")
    args = ap.parse_args(argv)
    private = Path(args.private_dir)
    labels_dir = Path(args.labels_dir) if args.labels_dir else [private / "labels", Path.home() / "Downloads"]
    study = load_study(private)
    labels = load_labels(labels_dir, study["key"], allow_page_mismatch=args.allow_page_mismatch)
    if not labels:
        raise SystemExit(f"no label files (labels-*.json exported from the page) in {labels_dir}")
    if not any(v["complete"] for v in labels.values()):
        raise SystemExit("the label files contain no complete items")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out = Path(args.out) if args.out else REPO / "eval/results/human-calibration" / stamp
    out.mkdir(parents=True, exist_ok=True)
    res = run_analysis(study, labels, juror_context_row(Path(args.juror_summary)))
    write_csv(out / "agreement.csv", res["agreement"], AGREE_COLS)
    write_csv(out / "scores_by_config.csv", res["scores"], SCORE_COLS)
    write_csv(out / "ppi.csv", res["ppi"], PPI_COLS)
    write_csv(out / "ranking.csv", res["ranking"], RANK_COLS)
    write_csv(out / "disagreements.csv", res["disagreements"], DIS_COLS)
    settings = load_json(REPO / "eval/judge_v2/settings.json")
    cap = study["capture"]
    manifest = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "git": {"commit": git("rev-parse", "HEAD"), "branch": git("rev-parse", "--abbrev-ref", "HEAD"), "dirty": bool(git("status", "--porcelain", "--", "eval/human_calibration", "eval/stats"))},
        "freezeTag": next((t for t in git("tag", "--list", "paper-freeze-*").split("\n") if t), None),
        "judge": {"version": settings["version"], "model": settings["judge"]["model"], "temperature": 0, "passThreshold": PASS_AT},
        "seed": load_json(Path(args.sample))["seed"],
        "cases": len({it["caseId"] for it in study["key"]["items"]}),
        "sceneCases": len({it["caseId"] for it in study["key"]["items"] if it["category"] == "SCENE_DESCRIPTION"}),
        "bootstrap": {"resamples": RESAMPLES, "seed": SEED, "unit": "case (20 clusters)", "interval": "95% percentile"},
        "labellers": {w: {"file": v["file"], "sha256": v["sha256"], "completeItems": v["complete"], "items": v["items"], "olderExportsIgnored": v.get("ignored", [])} for w, v in labels.items()},
        "freezeCheck": freeze_check(),
        "humanHumanAgreement": "present" if len(labels) >= 2 else "missing: only one labeller",
        "files": {"sample.json": sha256_file(Path(args.sample)), "key.json": sha256_file(private / "key.json"), "capture.json": sha256_file(private / "capture.json"),
                  "judge_records.json": sha256_file(private / "judge_records.json"), "analyze.py": sha256_file(HERE / "analyze.py"), "page": study["key"].get("pageSha256")},
        "judgeReRun": cap.get("reproduction"),
        "judgeRunFrozen": study["judge"].get("judgeRun"),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf8")
    (out / "NOTES.md").write_text(notes_text(res, labels, manifest), encoding="utf8")
    checked = leak_check(out, private)
    print(json.dumps({"out": str(out), "labellers": list(labels), "leakCheckedStrings": checked}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
