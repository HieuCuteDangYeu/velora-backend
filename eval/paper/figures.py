"""Figures as TikZ/pgfplots compiled with pdflatex: single column, grayscale-safe (line styles, markers and gray levels, no colour)."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import paperlib as P
from paperlib import BuildError

PREAMBLE = r"""\documentclass[border=2pt]{standalone}
\usepackage[T1]{fontenc}
\usepackage{pgfplots}
\usepgfplotslibrary{groupplots}
\usetikzlibrary{patterns}
\pgfplotsset{compat=1.16,every axis/.append style={font=\footnotesize,tick label style={font=\scriptsize},label style={font=\footnotesize},legend style={font=\scriptsize,draw=none,fill=none}}}
\begin{document}
"""
W = "3.3in"


def compile_tikz(name: str, body: str, outdir: Path) -> Path:
    outdir.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, SOURCE_DATE_EPOCH="1", FORCE_SOURCE_DATE="1")
    with tempfile.TemporaryDirectory() as td:
        tex = Path(td) / f"{name}.tex"
        tex.write_text(PREAMBLE + body + "\n\\end{document}\n")
        p = subprocess.run(["pdflatex", "-interaction=nonstopmode", "-halt-on-error", f"{name}.tex"], cwd=td, capture_output=True, text=True, env=env, timeout=180)
        if p.returncode != 0:
            raise BuildError(f"pdflatex failed for {name}:\n" + "\n".join(p.stdout.splitlines()[-25:]))
        dst = outdir / f"{name}.pdf"
        shutil.copy(Path(td) / f"{name}.pdf", dst)
        shutil.copy(tex, outdir / f"{name}.tex")
    return dst


def _coords(pts, fmt="{:.4g}") -> str:
    return " ".join("(" + ",".join(fmt.format(v) for v in p) + ")" for p in pts)


def fig_cdf(runs, reg, outdir: Path, meta: dict) -> None:
    run = runs["stream_5b"]
    rows = run.csv("table_attempts.csv").rows
    series = {}
    for label, key in (("before the fix", "before"), ("after the fix", "after")):
        sel = [r for r in rows if r["run"] == key]
        times = sorted(float(r["searchable_s"]) for r in sel if r["indexed"] == "yes" and r["searchable_s"])
        series[label] = (times, len(sel))
    plots = []
    for (label, (times, n)), style in zip(series.items(), ("dashed,thick", "solid,thick")):
        pts, k = [], 0
        for x in times:
            k += 1
            pts.append((x, k / n))
        steps = [(pts[0][0], 0)] + [p for pt in pts for p in ((pt[0], pt[1] - 1 / n), pt)]
        plots.append(rf"\addplot[black,{style},const plot=false] coordinates {{{_coords(steps)}}}; \addlegendentry{{{label} (n={n})}}")
    body = rf"""\begin{{tikzpicture}}\begin{{semilogxaxis}}[width={W},height=2.3in,xlabel={{seconds from upload to searchable}},ylabel={{share of all attempts}},xmin=50,xmax=5000,ymin=0,ymax=1.02,grid=both,grid style={{gray!25}},legend pos=south east]
{chr(10).join(plots)}
\end{{semilogxaxis}}\end{{tikzpicture}}"""
    compile_tikz("fig_searchable_cdf", body, outdir)
    meta["fig_searchable_cdf"] = {"source": f"{run.rel}/table_attempts.csv", "points": {k: len(v[0]) for k, v in series.items()}, "attempts": {k: v[1] for k, v in series.items()},
                                  "note": "failed attempts count in the denominator and never reach 1"}


STAGES = [("media_queue", "media queue", "black"), ("media_processing", "media processing", "gray!85"), ("media_evidence_and_index_wait", "wait for evidence/index", "gray!65"),
          ("evidence_transcribe_and_frames", "transcribe and frames", "gray!45"), ("embed", "embed", "gray!30"), ("persist_and_gate", "persist and gate", "gray!18"),
          ("project_to_qdrant", "project to Qdrant", "white"), ("activate", "activate", "white")]


def fig_stage_shares(runs, reg, outdir: Path, meta: dict) -> None:
    run = runs["stream_5b"]
    tab = run.csv("table_stage_shares_before_after.csv")
    groups = ["100 s clips", "5-9 min clips", "15-60 min talks"]
    labels, rows = [], []
    for g in groups:
        for s in ("before", "after"):
            found = tab.where(group=g, series=s)
            if not found or found[0].raw("indexed_reels") in ("", "0"):
                continue
            r = found[0]
            labels.append(f"{g} ({s})")
            rows.append([float(r.raw(c)) for c, _, _ in STAGES])
    ytick = ",".join(str(i) for i in range(len(labels)))
    plots = []
    for j, (col, name, fill) in enumerate(STAGES):
        pts = [(rows[i][j], i) for i in range(len(labels))]
        pat = "pattern=north east lines," if col in ("activate",) else ""
        plots.append(rf"\addplot[xbar stacked,fill={fill},{pat}draw=black,line width=0.3pt] coordinates {{{_coords(pts)}}}; \addlegendentry{{{name}}}")
    body = rf"""\begin{{tikzpicture}}\begin{{axis}}[xbar stacked,width={W},height=2.6in,xmin=0,xmax=100,xlabel={{share of time to searchable (\%)}},ytick={{{ytick}}},yticklabels={{{",".join(labels)}}},y dir=reverse,bar width=7pt,legend style={{at={{(0.5,-0.28)}},anchor=north,legend columns=2}},enlarge y limits=0.12,yticklabel style={{font=\tiny}}]
{chr(10).join(plots)}
\end{{axis}}\end{{tikzpicture}}"""
    compile_tikz("fig_stage_shares", body.replace("\\usepackage", "\\usepackage"), outdir)
    meta["fig_stage_shares"] = {"source": f"{run.rel}/table_stage_shares_before_after.csv", "bars": labels}


def fig_generation(runs, reg, outdir: Path, meta: dict) -> None:
    g, h = runs["gen"], runs["human"]
    tab, ppi = g.csv("table.csv"), h.csv("ppi.csv")
    order = ["full", "no_evidence_guardrail", "no_verifier", "no_sufficiency_check", "transcript_only", "naive_rag"]
    names = {c: c.replace("_", " ") for c in order}
    j_pts, p_pts = [], []
    for i, c in enumerate(order):
        r = tab.one(config=c)
        m, lo, hi = (float(r.raw(x)) for x in ("combined_mean", "combined_lo", "combined_hi"))
        j_pts.append(f"({m:.4f},{i}) += ({hi - m:.4f},0) -= ({m - lo:.4f},0)")
        pr = ppi.where(human="A", metric="combined", target=c)
        if pr:
            e, lo2, hi2 = (float(pr[0].raw(x)) for x in ("ppi_estimate", "ppi_lo", "ppi_hi"))
            lo2, hi2, e = max(0.0, lo2), min(1.0, hi2), min(1.0, max(0.0, e))
            p_pts.append(f"({e:.4f},{i + 0.28}) += ({hi2 - e:.4f},0) -= ({e - lo2:.4f},0)")
    ytick = ",".join(str(i + 0.14) for i in range(len(order)))
    body = rf"""\begin{{tikzpicture}}\begin{{axis}}[width={W},height=2.9in,xmin=0,xmax=1,xlabel={{combined score (mean and 95\% CI)}},ytick={{{ytick}}},yticklabels={{{",".join(names[c] for c in order)}}},y dir=reverse,legend style={{at={{(0.5,-0.25)}},anchor=north,legend columns=2}},grid=major,grid style={{gray!25}},enlarge y limits=0.1,yticklabel style={{font=\tiny}}]
\addplot[only marks,mark=square*,mark size=2pt,black,error bars/.cd,x dir=both,x explicit,error bar style={{black}}] coordinates {{{" ".join(j_pts)}}}; \addlegendentry{{judge, 68 cases}}
\addplot[only marks,mark=o,mark size=2pt,black,error bars/.cd,x dir=both,x explicit,error bar style={{black,dashed}}] coordinates {{{" ".join(p_pts)}}}; \addlegendentry{{human-corrected (PPI)}}
\end{{axis}}\end{{tikzpicture}}"""
    compile_tikz("fig_generation_ablation", body, outdir)
    meta["fig_generation_ablation"] = {"source": [f"{g.rel}/table.csv", f"{h.rel}/ppi.csv"], "configs": order, "ppi_missing": [c for c in order if not ppi.where(human='A', metric='combined', target=c)]}


def fig_judge_noise(runs, reg, outdir: Path, meta: dict) -> None:
    r = runs["judge_report"]
    s = r.json("summary.json")["rows"]
    conds = [("judge noise (5 repeats, fixed answers)", "fixed answers"), ("judge noise (3 judgements of identical t0 regenerations)", "identical regenerations"),
             ("answer regeneration (3 regenerations, t0, each judged once)", "regenerated, t=0"), ("answer regeneration (3 regenerations, t0.7, each judged once)", "regenerated, t=0.7")]
    def pick(cond, kind):
        for x in s:
            c, name = x["row"].split(" | ")
            if c == cond and ((kind == "old" and name.startswith("old: overall")) or (kind == "v2" and name.startswith("v2 single judgement: combined"))):
                return x
        raise BuildError(f"noise row not found: {cond} {kind}")
    old, v2 = [], []
    for i, (c, _) in enumerate(conds):
        a, b = pick(c, "old"), pick(c, "v2")
        old.append(f"({i - 0.15:.2f},{a['mean_sd']:.4f}) += (0,{a['sd_hi'] - a['mean_sd']:.4f}) -= (0,{a['mean_sd'] - a['sd_lo']:.4f})")
        v2.append(f"({i + 0.15:.2f},{b['mean_sd']:.4f}) += (0,{b['sd_hi'] - b['mean_sd']:.4f}) -= (0,{b['mean_sd'] - b['sd_lo']:.4f})")
    xt = ",".join(str(i) for i in range(len(conds)))
    body = rf"""\begin{{tikzpicture}}\begin{{axis}}[width={W},height=2.3in,ybar,bar width=8pt,ymin=0,ylabel={{mean per-item SD of the score}},xtick={{{xt}}},xticklabels={{{",".join(n for _, n in conds)}}},xticklabel style={{font=\tiny,rotate=20,anchor=east}},legend pos=north west,ymajorgrids,grid style={{gray!25}}]
\addplot[fill=white,draw=black,error bars/.cd,y dir=both,y explicit] coordinates {{{" ".join(old)}}}; \addlegendentry{{old judge}}
\addplot[fill=gray!60,draw=black,error bars/.cd,y dir=both,y explicit] coordinates {{{" ".join(v2)}}}; \addlegendentry{{Judge v2.4}}
\end{{axis}}\end{{tikzpicture}}"""
    compile_tikz("fig_judge_noise", body, outdir)
    meta["fig_judge_noise"] = {"source": f"{r.rel}/summary.json rows (mean_sd, sd_lo, sd_hi)", "conditions": [n for _, n in conds]}


def fig_hls(runs, reg, outdir: Path, meta: dict) -> None:
    run = runs["stream_first"]
    h = run.json("hls_seek.json")
    offs = sorted(float(x["offset"]) for x in h["rows"])
    n = len(offs)
    pts = [(0, 0)] + [p for k, x in enumerate(offs, 1) for p in ((x, (k - 1) / n), (x, k / n))]
    seg = h["summary"]["segmentSeconds"]["median"]
    p50, p95 = h["summary"]["offsetSeconds"]["p50"], h["summary"]["offsetSeconds"]["p95"]
    body = rf"""\begin{{tikzpicture}}\begin{{axis}}[width={W},height=2.2in,xlabel={{seek offset: start of the segment minus the requested time (s)}},ylabel={{share of {n} seeks}},xmin=0,xmax={seg},ymin=0,ymax=1.02,grid=both,grid style={{gray!25}},legend pos=south east]
\addplot[black,thick] coordinates {{{_coords(pts)}}}; \addlegendentry{{offset (n={n})}}
\addplot[black,dashed] coordinates {{({p50:.3f},0) ({p50:.3f},1)}}; \addlegendentry{{median {p50:.2f} s}}
\addplot[black,dotted,thick] coordinates {{({p95:.3f},0) ({p95:.3f},1)}}; \addlegendentry{{95th percentile {p95:.2f} s}}
\end{{axis}}\end{{tikzpicture}}"""
    compile_tikz("fig_hls_seek", body, outdir)
    meta["fig_hls_seek"] = {"source": f"{run.rel}/hls_seek.json rows[].offset, summary.offsetSeconds", "n": n, "segment_seconds": seg}


def fig_reranker_per_video(runs, reg, outdir: Path, meta: dict) -> None:
    run = runs["s9a"]
    rows = run.csv("per_video_differences.csv").rows
    per: dict[str, dict[str, float]] = {}
    for r in rows:
        if r["population"] == "all-pool-videos" and r["config"] == "no_reranker" and r["metric"] == "mrr" and r["counted"] == "True":
            per.setdefault(r["video"], {})[r["scope"]] = float(r["mean_diff"])
    scopes = [("reel", "one reel", "*", "black"), ("mixed:4", "four reels", "square", "gray!70"), ("whole", "whole index", "triangle*", "black")]
    vids = sorted((v for v in per if all(sc in per[v] for sc, *_ in scopes)), key=lambda v: (per[v]["reel"], v))
    if len(vids) != 22:
        raise BuildError(f"the per-video reranker figure expects 22 videos, found {len(vids)}")
    plots = []
    for sc, label, mark, col in scopes:
        pts = [(per[v][sc], i) for i, v in enumerate(vids)]
        fill = "mark options={fill=white}," if sc == "mixed:4" else ""
        plots.append(rf"\addplot[only marks,mark={mark},mark size=1.8pt,{col},{fill}] coordinates {{{_coords(pts)}}}; \addlegendentry{{{label}}}")
    ytick = ",".join(str(i) for i in range(len(vids)))
    body = rf"""\begin{{tikzpicture}}\begin{{axis}}[width={W},height=3.9in,xlabel={{MRR without the reranker minus full, per video}},ylabel={{22 videos, sorted by the one-reel effect}},ytick={{{ytick}}},yticklabels={{{",".join(str(i + 1) for i in range(len(vids)))}}},y dir=reverse,yticklabel style={{font=\tiny}},ymin=-0.8,ymax={len(vids) - 0.2},grid=both,grid style={{gray!25}},legend style={{at={{(0.5,-0.11)}},anchor=north,legend columns=3}},extra x ticks={{0}},extra x tick style={{grid=major,grid style={{black,thick}}}},extra x tick labels={{}}]
{chr(10).join(plots)}
\end{{axis}}\end{{tikzpicture}}"""
    compile_tikz("fig_reranker_per_video", body, outdir)
    meta["fig_reranker_per_video"] = {"source": f"{run.rel}/per_video_differences.csv (population all-pool-videos, config no_reranker, metric mrr, mean_diff)", "videos_in_order": vids,
                                      "note": "negative = lower without the reranker; videos sorted by the one-reel difference, ascending"}


def fig_cost_model(runs, reg, outdir: Path, meta: dict) -> None:
    run = runs["s9a"]
    res = run.csv("cost_residuals.csv").rows
    cm = run.csv("cost_model.csv")
    scope = "pooled (5b + both final arms)"
    pts: dict[str, list] = {}
    for r in res:
        if r["metric"] == "searchable_s" and r["scope"] == scope and r["method"] == "OLS":
            pts.setdefault(r["run"], []).append((float(r["duration_s"]) / 60.0, float(r["observed_s"])))
    ols, ts = cm.one(metric="searchable_s", scope=scope, method="OLS"), cm.one(metric="searchable_s", scope=scope, method="Theil-Sen")
    a, b = float(ols.raw("fixed_overhead_a_s")), float(ols.raw("seconds_per_video_minute_b"))
    a2, b2 = float(ts.raw("fixed_overhead_a_s")), float(ts.raw("seconds_per_video_minute_b"))
    marks = {"5b": ("o", "black", "5b (first fix build)"), "5c-groq": ("square*", "gray!60", "5c Groq"), "5c-cloudflare": ("triangle*", "black", "5c Cloudflare")}
    plots = []
    for k in ("5b", "5c-groq", "5c-cloudflare"):
        if k not in pts:
            raise BuildError(f"cost-model residuals have no run {k}")
        m, col, label = marks[k]
        plots.append(rf"\addplot[only marks,mark={m},mark size=1.6pt,{col}] coordinates {{{_coords(sorted(pts[k]))}}}; \addlegendentry{{{label}}}")
    xmax = 62
    plots.append(rf"\addplot[black,thick,domain=0:{xmax}] {{{a:.4f}+{b:.4f}*x}}; \addlegendentry{{OLS: {a:.0f} s + {b:.1f} s per minute}}")
    plots.append(rf"\addplot[black,dashed,thick,domain=0:{xmax}] {{{a2:.4f}+{b2:.4f}*x}}; \addlegendentry{{Theil--Sen}}")
    body = rf"""\begin{{tikzpicture}}\begin{{axis}}[width={W},height=2.6in,xlabel={{video length (minutes)}},ylabel={{seconds from upload to searchable}},xmin=0,xmax={xmax},ymin=0,grid=both,grid style={{gray!25}},legend pos=north west,legend cell align=left]
{chr(10).join(plots)}
\end{{axis}}\end{{tikzpicture}}"""
    compile_tikz("fig_cost_model", body, outdir)
    meta["fig_cost_model"] = {"source": [f"{run.rel}/cost_residuals.csv (searchable_s, pooled, OLS)", f"{run.rel}/cost_model.csv (OLS and Theil-Sen, pooled)"],
                              "attempts": {k: len(v) for k, v in pts.items()}, "line_ols": {"a_s": a, "b_s_per_minute": b}, "line_theil_sen": {"a_s": a2, "b_s_per_minute": b2}}


def fig_seek_vs_segment(runs, reg, outdir: Path, meta: dict) -> None:
    """Time to the cited frame against segment length, one line per network profile; one panel per player start policy."""
    run = runs["hls"]
    ss = run.csv("seek_summary.csv")
    profs = [("c1.5", "1.5 Mbps", "solid", "o"), ("c3", "3 Mbps", "dashed", "square*"), ("c8", "8 Mbps", "dotted", "triangle*"), ("step", "8/1.5/8 Mbps", "dashdotted", "diamond*")]
    panels, used, top = [], [], 0.0
    for variant, title in (("first", "hls.js default start"), ("low", "start on the lowest rendition")):
        plots = []
        for prof, label, dash, mark in profs:
            pts = []
            for seg in (1, 2, 4, 6):
                r = ss.one(variant=variant, lane="all", segmentSeconds=seg, profile=prof, mode="exact", metric="seekToFrameMs")
                y, lo, hi = (float(r.raw(c)) / 1000.0 for c in ("median", "median_lo", "median_hi"))
                top = max(top, hi)
                pts.append(f"({seg},{y:.4g}) += (0,{hi - y:.4g}) -= (0,{y - lo:.4g})")
                used.append(f"{run.rel}/seek_summary.csv [variant={variant},lane=all,segmentSeconds={seg},profile={prof},mode=exact,metric=seekToFrameMs] median, median_lo, median_hi")
            leg = rf"\addlegendentry{{{label}}}" if variant == "first" else ""
            plots.append(rf"\addplot[black,{dash},mark={mark},mark size=1.5pt,error bars/.cd,y dir=both,y explicit] coordinates {{{' '.join(pts)}}}; {leg}")
        panels.append((title, plots))
    ymax = round(top * 1.12 + 0.05, 1)
    axes = []
    for i, (title, plots) in enumerate(panels):
        pos = "" if i == 0 else ",at={(a.east)},anchor=west,xshift=0.35cm,yticklabels={},ylabel={}"
        legend = "legend pos=north west,legend cell align=left,legend style={font=\\scriptsize}" if i == 0 else "legend style={draw=none}"
        axes.append(rf"""\begin{{axis}}[{"name=a," if i == 0 else ""}width=3.1in,height=2.5in,title={{{title}}},title style={{font=\scriptsize}},xlabel={{segment length (s)}},ylabel={{seconds to the cited frame}},xmin=0.5,xmax=6.5,xtick={{1,2,4,6}},ymin=0,ymax={ymax},grid=both,grid style={{gray!25}},{legend}{pos}]
{chr(10).join(plots)}
\end{{axis}}""")
    body = "\\begin{tikzpicture}\n" + "\n".join(axes) + "\n\\end{tikzpicture}"
    compile_tikz("fig_seek_vs_segment", body, outdir)
    meta["fig_seek_vs_segment"] = {"source": sorted(set(used))[:4] + ["... one row per variant, segment length and profile"], "note": "median over 100 citations of the time from the seek call to the frame shown at the cited moment; bars are 95% bootstrap intervals resampling the 30 videos"}


ALL = [fig_cdf, fig_stage_shares, fig_generation, fig_judge_noise, fig_hls, fig_reranker_per_video, fig_cost_model, fig_seek_vs_segment]
