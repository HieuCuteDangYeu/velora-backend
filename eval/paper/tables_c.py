"""T7 transcription: provider latency and word difference, freshness by provider, retrieval Groq vs Cloudflare, accuracy, failure modes."""
from __future__ import annotations

import sys

import paperlib as P
from paperlib import CI, NA, Lab, Num, Table, derived, use
from tables_b import GROUPS

sys.path.insert(0, str(P.REPO / "eval" / "stats"))
from velora_stats import wilson_interval  # noqa: E402

VARIANTS = [("groq", "Groq whisper-large-v3-turbo"), ("cf", "Cloudflare, same model"), ("cf-nocond", "Cloudflare, no conditioning on earlier text"), ("cf-vad", "Cloudflare, voice-activity trim")]


def t7a_segments(reg, runs) -> Table:
    r = runs["stream_5c_tr"]
    tab = r.csv("table_transcription_providers.csv")
    cols = ["Provider", "Requests", "Success [Wilson]", "Latency p50 [CI] (s)", "Latency p95 (s)", "Median word diff. vs Groq", "p90 word diff.", "Longest repeated run"]
    note = (r"20 real Opus segments from the reels (the same audio for every provider), two repeats each, 40 requests per row. Word difference is word error rate against the Groq transcript of the same segment "
            r"(not against a reference, so it measures disagreement, not accuracy). Latency includes the upload. Longest repeated run: the longest run of one token repeated in a transcript. "
            r"Source: streaming 5c-transcription \texttt{table\_transcription\_providers.csv}.")
    t = Table("T7A", "Transcription providers on the same 20 audio segments: latency and word difference.", cols, "lccccccc", reg, note, wide=True)
    for v, label in VARIANTS:
        row = tab.one(variant=v)
        lo, hi = row.span("latency_p50_ci")
        ok = CI(row.n("success_rate", 2, True), row.n("wilson_lo", 2, True), row.n("wilson_hi", 2, True), digits=2)
        lat = CI(row.n("latency_p50_s", 1), lo, hi, digits=1, ci_digits=1)
        wd = row.n("median_wer_vs_groq", 3) if row.has("median_wer_vs_groq") else row.na("reference", "median_wer_vs_groq")
        p90 = row.n("p90_wer_vs_groq", 3) if row.has("p90_wer_vs_groq") else row.na("reference", "p90_wer_vs_groq")
        t.add_row(v, [Lab(label), row.n("requests", 0), ok, lat, row.n("latency_p95_s", 1), wd, p90, row.n("longest_repeated_token_run_max", 0)])
    return t


def t7b_freshness(reg, runs) -> Table:
    cols = ["Videos", "Provider", "Indexed (success, Wilson)", "Playable p50 [CI]", "Searchable p50 [CI]", "Searchable p95"]
    note = (r"First attempt per video on the fixed build, one upload at a time. The two arms ran back to back, not interleaved (Groq first, Cloudflare six hours later, "
            r"same homelab and same laptop media workers), so a difference between rows can come from the time of day as well as the provider. Every arm is one index per provider. "
            r"Seconds from the reel row's creation; intervals as in T5. Sources: streaming 5c-groq and 5c-cloudflare \texttt{table\_before\_after.csv}.")
    t = Table("T7B", "End-to-end freshness by transcription provider (fixed build).", cols, "llcccc", reg, note, wide=True)
    series = "after fix, first attempt per video"
    for g in GROUPS:
        for key, label in (("stream_5c_groq", "Groq"), ("stream_5c_cf", "Cloudflare")):
            run = runs[key]; r = run.csv("table_before_after.csv").one(group=g, series=series)
            k, n = r.n("indexed", 0), r.n("attempts", 0)
            w = wilson_interval(int(k.value), int(n.value)); how = f"wilson_interval({k.src}, {n.src})"
            succ = CI(derived(k.value / n.value, how, run.rel, 2, True), derived(w["lo"], how + " lo", run.rel, 2, True), derived(w["hi"], how + " hi", run.rel, 2, True), digits=2)
            def ci(v, lo, hi):
                return CI(r.n(v, 1), r.n(lo, 1), r.n(hi, 1), digits=1, ci_digits=1) if r.has(v) and r.has(lo) else r.na("none indexed", v)
            t.add_row(f"{g[:5]}{label[:2]}", [Lab(g), Lab(label), succ, ci("playable_p50_s", "playable_p50_ci_lo", "playable_p50_ci_hi"),
                                              ci("searchable_p50_s", "searchable_p50_ci_lo", "searchable_p50_ci_hi"), r.n("searchable_p95_s", 1) if r.has("searchable_p95_s") else r.na("none indexed", "searchable_p95_s")])
    return t


def t7c_retrieval(reg, runs) -> Table:
    run = runs["tr_retrieval"]
    cols = ["Scope, stage", "Rows", "MRR Cloudflare", "MRR Groq", "Groq minus CF [CI]", "R@5 Cloudflare", "R@5 Groq", "Groq minus CF [CI]"]
    note = (r"The same 181 reviewed questions answered from two indexes built with the same pipeline from the same 17 videos, differing in the speech-to-text provider "
            r"(one index per provider). Difference is Groq minus Cloudflare with a paired bootstrap 95\% interval (not Holm-adjusted); \textbf{bold}: the interval excludes 0. "
            r"The Vietnamese cell is 20 questions from three videos, the one place where the arms separate. Sources: transcription \texttt{breakdown\_*.csv}.")
    t = Table("T7C", "Retrieval on the Groq index against the Cloudflare index, overall and in Vietnamese.", cols, "lccccccc", reg, note, wide=True)
    for scope, stage, f in (("one reel", "rerank", "breakdown_reel_rerank.csv"), ("one reel", "retrieval only", "breakdown_reel_retrieval.csv"),
                            ("four reels", "rerank", "breakdown_mixed4_rerank.csv"), ("four reels", "retrieval only", "breakdown_mixed4_retrieval.csv")):
        tab = run.csv(f)
        for grp, val, glabel in (("all", "all", "all"), ("language", "vi", "Vietnamese")):
            rr = tab.one(group=grp, value=val, metric="rr"); r5 = tab.one(group=grp, value=val, metric="recall5")
            def dci(r):
                lo, hi = r.n("ci_lo", 2), r.n("ci_hi", 2)
                return CI(r.n("diff", 3), lo, hi, bold=lo.value > 0 or hi.value < 0, digits=3, ci_digits=2)
            t.add_row(f"{scope[:4]}{stage[:3]}{glabel[:3]}", [Lab(f"{scope}, {stage}, {glabel}"), rr.n("n", 0), rr.n("a", 3), rr.n("b", 3), dci(rr), r5.n("a", 3), r5.n("b", 3), dci(r5)])
    return t


def t7d_accuracy(reg, runs) -> Table:
    run = runs["tr_retrieval"]
    acc = run.csv("transcript_accuracy.csv")
    cols = ["Video (language)", "Reference words or characters", "Cloudflare error rate", "Groq error rate", "Distance between the two"]
    note = (r"Error rate against a manual caption (word error rate for English, character error rate for Korean). Videos with no manual caption have auto-captions only, "
            r"which are themselves ASR output and are not used as a reference here. One video per row, so there is no interval. Source: transcription \texttt{transcript\_accuracy.csv}.")
    t = Table("T7D", "Transcript accuracy on the four videos with a manual caption.", cols, "lcccc", reg, note, wide=False)
    for d in acc.rows:
        if d["reference_tier"] != "manual":
            continue
        r = acc.one(fixture=d["fixture"])
        t.add_row(d["fixture"][-6:], [Lab(f"{d['fixture'].replace('diverse-', '')} ({d['language']}, {d['unit']})"), r.n("reference_tokens", 0), r.n("cloudflare_error_rate", 3, True), r.n("groq_error_rate", 3, True), r.n("arm_distance_rate", 3, True)])
    return t


def t7e_failures(reg, runs) -> Table:
    run = runs["tr_retrieval"]
    acc, dg = run.csv("transcript_accuracy.csv"), run.csv("transcript_diagnostics.csv")
    cols = ["Video (language)", "Groq: no-vowel word share", "Cloudflare: no-vowel word share", "Groq: repeated 5-gram share", "Cloudflare: repeated 5-gram share"]
    note = (r"No-vowel word share: the share of short tokens with no vowel, a count of words whose diacritics were dropped (Groq on Vietnamese). Repeated 5-gram share: the share of word 5-grams that repeat, "
            r"a count of repetition loops (Cloudflare on two short Vietnamese videos). Rows: the four videos tagged Vietnamese, then the median of the other 13. "
            r"A value of 1.0 for no-vowel share on one video is a non-spaced script, not dropped diacritics. Source: transcription \texttt{transcript\_diagnostics.csv}.")
    t = Table("T7E", "Failure modes of the two providers.", cols, "lcccc", reg, note, wide=False)
    vi = [d["fixture"] for d in acc.rows if d["language"] == "vi"]
    others = [d["fixture"] for d in acc.rows if d["language"] != "vi"]
    t.note = t.note.replace("the four videos tagged Vietnamese, then the median of the other 13", f"the {len(vi)} videos tagged Vietnamese in the accuracy table, then the median of the other {len(others)}")
    for fx in vi:
        r = dg.one(fixture=fx)
        t.add_row(fx[-6:], [Lab(f"{fx.replace('diverse-', '')} (vi)"), r.n("groq_vowelless_share", 2, True), r.n("cloudflare_vowelless_share", 2, True), r.n("groq_repeat_share", 2, True), r.n("cloudflare_repeat_share", 2, True)])
    def med(col):
        vals = sorted(float(dg.one(fixture=f).raw(col)) for f in others)
        m = vals[len(vals) // 2] if len(vals) % 2 else (vals[len(vals) // 2 - 1] + vals[len(vals) // 2]) / 2
        return derived(m, f"median of {col} over the {len(others)} non-Vietnamese fixtures in {run.rel}/transcript_diagnostics.csv", run.rel, 2, True)
    t.rule()
    t.add_row("others", [Lab(f"median of the other {len(others)} videos"), med("groq_vowelless_share"), med("cloudflare_vowelless_share"), med("groq_repeat_share"), med("cloudflare_repeat_share")])
    return t
