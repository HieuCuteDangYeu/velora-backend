#!/usr/bin/env python3
"""Goal 13B step 4 helpers: plan metadata and the Langfuse stage-timing export (read-only; nothing is pushed to Langfuse).

    python3 -B eval/stats-13b/ux13b_langfuse.py meta   --plan PLAN.json --run RUNDIR
    python3 -B eval/stats-13b/ux13b_langfuse.py stages --run RUNDIR            # needs LANGFUSE_* in the environment

`meta` writes RUNDIR/plan_meta.json (case id, phase, answerable, flags, gold range, video id; no question text).
`stages` reads RUNDIR/results.jsonl, downloads the observations of the run window from Langfuse Cloud (v2 observations API, core and time
fields only: no prompts, no answers), matches them to questions by session id (= conversation id) and writes
  RUNDIR/langfuse_observations.json  one row per observation (id, trace, session, name, type, parent, start, end)
  RUNDIR/stages.json                 case id -> seconds per stage (null when the stage did not run)
  RUNDIR/langfuse_units.json         observations and traces per question (billing units = 1 trace + observations; scores are not written)
so nothing depends on Langfuse after its 30-day retention.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import statistics
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

# stage -> observation names (all are spans of the ai-service RAG workflow); "guardrails" is every observation of type GUARDRAIL
STAGES = {
    "router": ["rag.queryRouterNode"],
    "retrieval": ["rag.contextToolAgentNode"],
    "sufficiency": ["rag.contextSufficiencyNode"],
    "draft": ["rag.draftAnswerNode"],
    "verifier": ["rag.verifierNode"],
    "citations": ["rag.citationNode"],
}


def parse(ts: str) -> datetime:
    return datetime.fromisoformat(ts.replace("Z", "+00:00"))


def cmd_meta(plan: Path, run: Path) -> None:
    items = json.loads(plan.read_text())["items"]
    meta = [{"caseId": i["caseId"], "phase": i["phase"], "answerable": i["answerable"], "answerType": i["answerType"], "video": i["youtubeId"],
             "boundaryFlagged": i["boundaryFlagged"], "anyFlagged": i["anyFlagged"], "goldStartSec": i["goldStartSec"], "goldEndSec": i["goldEndSec"]} for i in items]
    run.mkdir(parents=True, exist_ok=True)
    (run / "plan_meta.json").write_text(json.dumps(meta, indent=1) + "\n")
    print(f"plan_meta.json: {len(meta)} items")


def fetch_all(since: datetime) -> list[dict]:
    base = os.environ["LANGFUSE_BASE_URL"].rstrip("/")
    token = base64.b64encode(f"{os.environ['LANGFUSE_PUBLIC_KEY']}:{os.environ['LANGFUSE_SECRET_KEY']}".encode()).decode()
    rows, cursor = [], None
    while True:
        q = {"limit": "1000", "fields": "core,basic,time", "fromStartTime": since.strftime("%Y-%m-%dT%H:%M:%SZ")}
        if cursor:
            q["cursor"] = cursor
        req = urllib.request.Request(f"{base}/api/public/v2/observations?{urllib.parse.urlencode(q)}", headers={"Authorization": f"Basic {token}"})
        d = json.load(urllib.request.urlopen(req, timeout=60))
        rows += d.get("data", [])
        cursor = (d.get("meta") or {}).get("cursor")
        if not cursor or not d.get("data"):
            return rows


def cmd_stages(run: Path) -> None:
    results = [json.loads(l) for l in (run / "results.jsonl").read_text().splitlines() if l.strip()]
    convs = {r["conversationId"]: r["caseId"] for r in results if r.get("conversationId")}
    since = min(parse(r["startedAt"]) for r in results) - timedelta(minutes=5)
    obs = [o for o in fetch_all(since) if o.get("sessionId") in convs]
    slim = [{"id": o["id"], "traceId": o["traceId"], "sessionId": o["sessionId"], "caseId": convs[o["sessionId"]], "name": o["name"], "type": o["type"],
             "parentObservationId": o.get("parentObservationId"), "startTime": o["startTime"], "endTime": o.get("endTime")} for o in obs]
    (run / "langfuse_observations.json").write_text(json.dumps(slim, indent=1) + "\n")
    stages, units = {}, {}
    by_case: dict[str, list[dict]] = {}
    for o in slim:
        by_case.setdefault(o["caseId"], []).append(o)
    for case, rows in by_case.items():
        dur = lambda o: (parse(o["endTime"]) - parse(o["startTime"])).total_seconds() if o["endTime"] else None
        s = {}
        for stage, names in STAGES.items():
            ds = [dur(o) for o in rows if o["name"] in names and dur(o) is not None]
            s[stage] = round(sum(ds), 3) if ds else None
        gs = [dur(o) for o in rows if o["type"] == "GUARDRAIL" and dur(o) is not None]
        s["guardrails"] = round(sum(gs), 3) if gs else None
        root = [o for o in rows if o["name"] == "rag.workflow"]
        s["workflow"] = round(dur(root[0]), 3) if root and dur(root[0]) is not None else None
        stages[case] = s
        units[case] = {"traces": len({o["traceId"] for o in rows}), "observations": len(rows), "units": len({o["traceId"] for o in rows}) + len(rows)}
    missing = [c for c in convs.values() if c not in stages]
    (run / "stages.json").write_text(json.dumps(stages, indent=1) + "\n")
    tot = [u["units"] for u in units.values()]
    (run / "langfuse_units.json").write_text(json.dumps({"per_question": units, "questions_with_trace": len(units), "questions_without_trace": missing,
                                                           "units_total": sum(tot), "units_per_question_median": statistics.median(tot) if tot else None,
                                                           "note": "units = traces + observations; no scores are written by the application"}, indent=1) + "\n")
    print(f"questions {len(convs)}; with trace {len(units)}; without {len(missing)}; observations {len(slim)}; units {sum(tot)}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["meta", "stages"])
    ap.add_argument("--plan", type=Path)
    ap.add_argument("--run", type=Path, required=True)
    a = ap.parse_args(argv)
    cmd_meta(a.plan, a.run) if a.cmd == "meta" else cmd_stages(a.run)
    return 0


if __name__ == "__main__":
    sys.exit(main())
