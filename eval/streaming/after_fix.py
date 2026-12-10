#!/usr/bin/env python3
"""Short vs long time-to-searchable with both groups on the pipeline after the two production fixes.

    python3 eval/streaming/after_fix.py <results root> <out dir> <repeat run> <failed-videos run> <earlier long re-run>...

Short: the 17 clips uploaded again (<repeat run>) plus the 3 clips that had failed (<failed-videos run>). Long: every re-run
of a long talk (<failed-videos run> and the earlier long re-runs). The latest attempt per video is plotted; failed attempts are
counted in the table.
"""
import os, sys
import report

def main(root, out, repeat, failed, *earlier):
    runs = lambda names: report.load_reruns([os.path.join(root, n) for n in names])
    short = [r for r in runs([repeat, failed]) if r["group"] != "long"]
    long = [r for r in runs([*earlier, failed]) if r["group"] == "long"]
    table = report.rerun_summary(short, "short (<10 min)") + report.rerun_summary(long, "long talks")
    report.write_csv(os.path.join(out, "table_after_fix.csv"), table)
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(6.6, 4.2))
    for name, rows, color in (("short (<10 min)", short, "#1b6ca8"), ("long (15-53 min)", long, "#c2571a")):
        g = report.latest(rows); v = sorted(r["toSearchable"] for r in g if r["toSearchable"] is not None)
        ax.step(v, [(i + 1) / len(g) for i in range(len(v))], where="post", label=f"{name}: {len(v)} of {len(g)} indexed", color=color, lw=2, marker="o", ms=3)
    ax.set_xlabel("time from reel created (s)"); ax.set_ylabel("share of all videos in the group"); ax.set_ylim(0, 1.02); ax.grid(alpha=.3); ax.legend(frameon=False, fontsize=8, loc="lower right")
    ax.set_title("Time to searchable after the fixes, one reel at a time"); fig.tight_layout(); fig.savefig(os.path.join(out, "fig_cdf_time_to_searchable_after_fix.png"), dpi=160); plt.close(fig)
    for row in table: print({k: v for k, v in row.items() if not k.startswith("share_")})

if __name__ == "__main__":
    main(*sys.argv[1:])
