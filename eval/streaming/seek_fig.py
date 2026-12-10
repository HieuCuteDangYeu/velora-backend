#!/usr/bin/env python3
"""Histogram of the HLS seek offsets: python3 eval/streaming/seek_fig.py <results dir with hls_seek.json>"""
import json, os, sys
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt

d = sys.argv[1]
data = json.load(open(os.path.join(d, "hls_seek.json")))
v = [r["offset"] for r in data["rows"]]
s = data["summary"]; o = s["offsetSeconds"]
fig, ax = plt.subplots(figsize=(6.6, 3.8))
ax.hist(v, bins=[i * 0.25 for i in range(9)], color="#1b6ca8", edgecolor="white")
ax.set_xlabel("seconds of playback before the cited start"); ax.set_ylabel("citations")
ax.set_title(f"HLS seek offset, {s['n']} citations, {s['segmentSeconds']['median']} s segments (p50 {o['p50']:.2f}, p95 {o['p95']:.2f}, max {o['max']:.2f})", fontsize=10)
fig.tight_layout(); fig.savefig(os.path.join(d, "fig_hls_seek_offset.png"), dpi=160)
