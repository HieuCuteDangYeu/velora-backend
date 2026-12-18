#!/usr/bin/env python3
"""T1 (freshness) numbers for the Goal 13A ingestion run, with the definitions of PREREG.md.

    python3 -B eval/dataset-v2/t1_summary.py eval/results/freshness-v2/<ts>

Reads freshness.jsonl and playable.json (written by eval/streaming/fix_playable.py from the media-completion outbox event).
Time zero = the upload request sent by the harness. playable = createdAt of the media-completion outbox event (processingCompletedAt is rewritten
later, so it overstates; that figure is reported next to it, not used). searchable = first 200 ms probe tick with active documents, else the
projection time, else Reel.indexCompletedAt. Short = duration <= 180 s.
Writes t1_summary.json and t1_per_video.csv in the results folder (video ids and numbers only, no text).
Videos whose upload-to-searchable window overlaps a known production incident are flagged and reported with and without them.
"""
import csv, datetime, json, os, sys

# incidents on 2026-12-18 (UTC): user-service and ai-service crash-looped on a stale docker DNS answer (12:42:20 to 12:53:30);
# the harness itself was stopped while login returned 500 (10:28 to 12:54) and resumed afterwards.
def utc(s): return int(datetime.datetime.fromisoformat(s).replace(tzinfo=datetime.timezone.utc).timestamp() * 1000)
INCIDENTS = [("service_crash_loop", utc("2026-12-18T12:42:20"), utc("2026-12-18T12:53:30")),
             ("login_outage_harness_stopped", utc("2026-12-18T10:28:00"), utc("2026-12-18T12:54:00"))]

def q(v, p):
    s = sorted(v)
    if not s: return None
    i = (len(s) - 1) * p; lo = int(i); hi = min(lo + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (i - lo)

def stats(v):
    return {"n": len(v), "median": None if not v else round(q(v, .5), 1), "p90": None if not v else round(q(v, .9), 1), "max": None if not v else round(max(v), 1)}

def main(d):
    rows = [json.loads(l) for l in open(os.path.join(d, "freshness.jsonl")) if l.strip()]
    fix = json.load(open(os.path.join(d, "playable.json")))
    per = []
    for r in rows:
        t, t0 = r["timestamps"], r["uploadStartLocal"]
        playable = fix.get(r["guid"], {}).get("playable") or t["playable"]
        searchable = (r["probe"].get("firstActiveAtMs") or t.get("projected") or t.get("indexCompleted"))
        if r.get("resumedProbeNote"): searchable = r["probe"].get("firstActiveAtMs") or searchable
        hit = [n for n, a, b in INCIDENTS if t0 <= b and searchable >= a]
        per.append({"video": r["guid"], "group": r["group"], "durationSeconds": round(r["durationSeconds"], 1), "bytes": r["bytes"],
                    "toPlayableS": round((playable - t0) / 1000, 1), "toPlayableUncorrectedS": round((t["playable"] - t0) / 1000, 1),
                    "toSearchableS": round((searchable - t0) / 1000, 1), "probeTicks": r["probe"]["probes"], "violations": r["probe"]["violations"],
                    "qdrantViolations": (r["qdrantProbe"].get("summary") or {}).get("violations", 0), "attempts": r["attemptsSeen"],
                    "metadataDegradedAttempts": r["metadataDegradedAttempts"], "failed": bool(r.get("failed") or r.get("timedOut")),
                    "incident": ",".join(hit)})
    short = [p for p in per if p["durationSeconds"] <= 180]
    long_ = [p for p in per if p["durationSeconds"] > 180]
    clean = [p for p in short if not p["incident"]]
    out = {
        "run": os.path.basename(os.path.normpath(d)), "videos": len(per), "failed": sum(p["failed"] for p in per),
        "short": {"toPlayableS": stats([p["toPlayableS"] for p in short]), "toPlayableUncorrectedS": stats([p["toPlayableUncorrectedS"] for p in short]),
                  "toSearchableS": stats([p["toSearchableS"] for p in short])},
        "shortWithoutIncidentVideos": {"toPlayableS": stats([p["toPlayableS"] for p in clean]), "toSearchableS": stats([p["toSearchableS"] for p in clean]),
                                       "excluded": [p["video"] for p in short if p["incident"]]},
        "long": {"toPlayableS": stats([p["toPlayableS"] for p in long_]), "toSearchableS": stats([p["toSearchableS"] for p in long_])},
        "probeTicks": sum(p["probeTicks"] for p in per), "readerVisibleViolations": sum(p["violations"] for p in per),
        "qdrantViolations": sum(p["qdrantViolations"] for p in per), "videosWithMoreThanOneAttempt": [p["video"] for p in per if p["attempts"] > 1],
        "videosWithMetadataDegradedAttempt": [p["video"] for p in per if p["metadataDegradedAttempts"]],
        "incidentFlagged": [{"video": p["video"], "incident": p["incident"]} for p in per if p["incident"]],
        "targets": {"allPlayable": all(not p["failed"] for p in per),
                    "shortMedianPlayableLe60": (q([p["toPlayableS"] for p in short], .5) or 1e9) <= 60,
                    "shortP90SearchableLe300": (q([p["toSearchableS"] for p in short], .9) or 1e9) <= 300,
                    "zeroViolations": sum(p["violations"] + p["qdrantViolations"] for p in per) == 0},
    }
    json.dump(out, open(os.path.join(d, "t1_summary.json"), "w"), indent=2)
    with open(os.path.join(d, "t1_per_video.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(per[0].keys())); w.writeheader(); w.writerows(per)
    print(json.dumps(out, indent=1))

if __name__ == "__main__":
    main(sys.argv[1])
