"""Goal 9B item 4: the second-labeller packet (draw, page, guide) and the A-B agreement analysis."""
from __future__ import annotations

import csv
import hashlib
import json
import subprocess
from pathlib import Path

from common9b import G, HC_PRIVATE, PRIVATE, REPO, SEED, InputMismatch, load_json, sha256_file, write_csv

import analyze as HA

PACKET_SEED = 20261215
PACKET_SIZE = 30
PACKET_DIR = PRIVATE / "packet-B"
GUIDE = Path(__file__).resolve().parent / "LABELLER-B-GUIDE.md"
RESAMPLES_AB = 10_000


def draw(key: dict, labels_a: dict, *, total: int = PACKET_SIZE, seed: int = PACKET_SEED) -> dict:
    """30 of the items labeller A finished, shared out over (configuration, A's acceptable yes/no), then put in an order of their own."""
    by_item = {it["itemId"]: it for it in key["items"]}
    ids = sorted(labels_a)
    strata = [f"{by_item[i]['config']}|A:{'acceptable' if labels_a[i]['acceptable'] == 'yes' else 'not acceptable'}" for i in ids]
    r = G.stratified_sample(ids, strata, total, seed=seed)
    picked = [u for v in r["chosen"].values() for u in v]
    order = sorted(picked, key=lambda u: hashlib.sha256(f"{seed}:page-order:{u}".encode()).hexdigest())
    return {"seed": seed, "labeller": "B", "itemIds": order, "allocation": r["allocation"], "stratumSizes": r["sizes"], "population": len(ids)}


def build(study: dict, labels_a: dict, out_dir: Path = PACKET_DIR) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    sample = draw(study["key"], labels_a["A"]["labels"])
    sample_file = out_dir / "sample.json"
    sample_file.write_text(json.dumps(sample, indent=2) + "\n")
    sample_file.chmod(0o600)
    res = subprocess.run(["node", str(Path(__file__).resolve().parent / "build_packet.cjs"), "--items", str(HC_PRIVATE / "items.json"), "--sample", str(sample_file),
                          "--out", str(out_dir / "labelling-B.html"), "--key", str(out_dir / "key.json")], capture_output=True, text=True, check=True)
    info = json.loads(res.stdout)
    (out_dir / "LABELLER-B-GUIDE.md").write_text(GUIDE.read_text())
    return {"sample": sample, **info, "sampleSha256": sha256_file(sample_file), "pageFileSha256": sha256_file(out_dir / "labelling-B.html"), "dir": str(out_dir)}


def aggregate_description(study: dict, sample: dict, labels_a: dict) -> dict:
    """What may be committed about the draw: counts per stratum and the ids (an item id says nothing about A's label or the configuration)."""
    by_item = {it["itemId"]: it for it in study["key"]["items"]} if study.get("key") else {}
    cases = len({by_item[i]["caseId"] for i in sample["itemIds"] if i in by_item}) or None
    return {"seed": sample["seed"], "size": len(sample["itemIds"]), "cases": cases, "population": sample["population"], "stratification": "configuration x labeller A acceptable yes/no (largest remainder, at least one per stratum, hash order inside a stratum)",
            "allocation": sample["allocation"], "stratumSizes": sample["stratumSizes"], "itemIds": sample["itemIds"]}


# ------------------------------------------------------------------ analysis once B's export exists


def load_b(path: Path, packet_key: dict, main_key: dict | None = None) -> dict:
    """B's export. It may come from the 30-item packet page (`page` = "packet") or from the full labelling page that A used (`page` = "full", all 100 items)."""
    doc = load_json(path)
    if doc.get("format") != "velora-human-calibration-labels-v1" or doc.get("labeller") != "B":
        raise InputMismatch(f"{path.name} is not an export of labeller B from the labelling page")
    if doc.get("pageDataSha256") == packet_key["pageDataSha256"]:
        page = "packet"
    elif main_key is not None and doc.get("pageDataSha256") == main_key.get("pageDataSha256"):
        page = "full"
    else:
        raise InputMismatch(f"{path.name} was exported from a different page than the B packet or the full labelling page (pageDataSha256 differs)")
    done = {x["itemId"]: x for x in doc["labels"] if x.get("complete")}
    return {"file": path.name, "sha256": sha256_file(path), "labels": done, "complete": len(done), "items": len(doc["labels"]), "page": page}


def agreement_ab(study: dict, labels_a: dict[str, dict], labels_b: dict[str, dict], *, resamples: int = RESAMPLES_AB) -> list[dict]:
    """Human A vs human B on the items both finished (pass, claim support, key points), and each of them against the judge on the same items.
    labels_*: itemId -> label as exported by the page. Cases are the clusters of every bootstrap."""
    key, cap, jrec, wts = study["key"], study["capture"]["items"], study["judge"]["rows"], study["weights"]
    by_item = {it["itemId"]: it for it in key["items"]}
    judge = {(r["config"], r["caseId"]): r for r in jrec}
    ids = sorted(set(labels_a) & set(labels_b))
    H = {w: {i: HA.human_item(lab[i], cap[i], wts[by_item[i]["caseId"]]) for i in ids} for w, lab in (("A", labels_a), ("B", labels_b))}
    old = HA.RESAMPLES
    HA.RESAMPLES = resamples
    try:
        rows = []
        for scope, keep in (("all_items", lambda i: True), ("answered_items", lambda i: cap[i]["answered"])):
            sel = [i for i in ids if keep(i)]
            cl = [by_item[i]["caseId"] for i in sel]
            rows.append(HA.agreement_row("human A vs human B", "answer acceptable (yes/no)", scope, [(H["A"][i]["acceptable"], H["B"][i]["acceptable"]) for i in sel], cl))
            rows.append(HA.agreement_row("human A vs human B", "pass derived from human scores (combined >= 0.7)", scope, [(H["A"][i]["pass_scores"], H["B"][i]["pass_scores"]) for i in sel], cl))
            crow, ccl, nrow, ncl = [], [], [], []
            for i in sel:
                for x, y in zip(H["A"][i]["claims"], H["B"][i]["claims"]):
                    crow.append((x == "supported", y == "supported")); ccl.append(by_item[i]["caseId"])
                for nid, x in H["A"][i]["nuggets"].items():
                    nrow.append((x, H["B"][i]["nuggets"][nid])); ncl.append(by_item[i]["caseId"])
            rows.append(HA.agreement_row("human A vs human B", "claim support (supported / not supported)", scope, crow, ccl))
            rows.append(HA.agreement_row("human A vs human B", "key point presence, linear-weighted (absent < partial < present)", scope, nrow, ncl, kind="linear-weighted"))
            for w in ("A", "B"):
                rows.append(HA.agreement_row(f"human {w} vs judge (same items)", "answer acceptable (human yes/no) vs judge pass", scope,
                                             [(H[w][i]["acceptable"], bool(judge[(by_item[i]["config"], by_item[i]["caseId"])]["pass"])) for i in sel], cl))
        return rows
    finally:
        HA.RESAMPLES = old


AGREE_COLS = ["pair", "quantity", "scope", "kind", "n_units", "n_cases", "kappa", "kappa_lo", "kappa_hi", "kappa_undefined_resamples", "raw_agreement", "raw_lo", "raw_hi"]
