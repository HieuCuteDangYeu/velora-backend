#!/usr/bin/env python3
"""Corrects "playable" in the freshness results.

    python3 eval/streaming/fix_playable.py <logs root> <results dir>...

Reel.processingCompletedAt is written again when the evidence step finishes, so it is later than the moment the HLS became
playable. The media-completion transaction also inserts the follow-up reel.media.requested.v1 outbox event, whose createdAt is
that moment (it matched the client's first sight of mediaStatus COMPLETED within about a second). Writes <results dir>/playable.json
{video guid: {playable, mediaStarted}} in epoch ms; report.py applies it. mediaStarted is null when the row's processingStartedAt
was rewritten too (it is then later than the real playable time).
"""
import datetime, glob, json, os, sys

def ms(s):
    return int(datetime.datetime.fromisoformat(s.replace("Z", "")).replace(tzinfo=datetime.timezone.utc).timestamp() * 1000)

def correction(rows):
    events = [o for o in rows["outbox"] if o["eventType"] == "reel.media.requested.v1"]
    if len(events) < 2: return None
    playable = ms(events[1]["createdAt"]); started = rows["reel"].get("processingStartedAt")
    started = ms(started) if started else None
    return {"playable": playable, "mediaStarted": started if started and started <= playable else None}

def main(logs, dirs):
    for d in dirs:
        run = os.path.basename(os.path.normpath(d)); out = {}; missing = []
        for line in open(os.path.join(d, "freshness.jsonl")):
            if not line.strip(): continue
            r = json.loads(line)
            files = glob.glob(os.path.join(logs, run, f"*-{r['guid'][:8]}.rows.json"))
            c = correction(json.load(open(files[0]))) if files else None
            if c: out[r["guid"]] = c
            else: missing.append(r["guid"][:8])
        json.dump(out, open(os.path.join(d, "playable.json"), "w"), indent=1)
        print(run, "corrected", len(out), "not corrected", missing)

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
