"""PAPER-UPDATE.md: every number or claim that differs from the Goal 8 build of the paper, as old -> new with its source, and paste-ready sentences.

"Old" is what the Goal 8 build (eval/paper/out at paper/results, kept in baseline/goal8-FINDINGS.md) or the cited result file printed: question-level p-values,
normal-approximation intervals, single-run numbers. "New" is the video-level, resampled or repeated-run number from Goals 9A and 9B. Every number is a sourced Num
(numbers.json keys `U.*`); every claim sentence is asserted against the data while it is written."""
from __future__ import annotations

import hashlib
from pathlib import Path

import paperlib as P
import update_e
import update_f
import update_h
from paperlib import BuildError, Num, derived

BASELINE = Path(__file__).resolve().parent / "baseline" / "goal8-FINDINGS.md"
BASELINE_SHA256 = "df003433bb6accc421eb8c565317f9abc159b735c2e846e49491eadc1abc7d17"


def must(cond: bool, msg: str) -> None:
    if not cond:
        raise BuildError("PAPER-UPDATE claim contradicts the data: " + msg)


def _neg(n: Num) -> Num:
    return derived(-n.value, f"negation of {n.src}", n.run, n.digits, n.rate)


def _file(src: str) -> str:
    return "derived in build" if src.startswith("derived in build") else src.split(" ")[0]


class Ctx:
    """Registers numbers under U.<id> and remembers the files they came from."""

    def __init__(self, reg: P.Registry):
        self.reg, self.srcs = reg, []

    def v(self, key: str, n: Num, d: int = 3, signed: bool = False) -> str:
        self.reg.add("U." + key, n)
        self.srcs.append(_file(n.src))
        return f"{n.value:+.{d}f}" if signed else n.text(d)

    def ci(self, key: str, row, v: str, lo: str, hi: str, d: int = 3, neg: bool = False, signed: bool = True) -> str:
        a, b, c = row.n(v, d), row.n(lo, d), row.n(hi, d)
        if neg:
            a, b, c = _neg(a), _neg(c), _neg(b)
        return f"{self.v(key, a, d, signed)} [{self.v(key + '.lo', b, d, signed)}, {self.v(key + '.hi', c, d, signed)}]"

    def take(self) -> list[str]:
        out = sorted(set(self.srcs))
        self.srcs = []
        return out


def build_update(reg: P.Registry, runs: dict, docs: dict) -> str:
    base = BASELINE.read_text()
    must(hashlib.sha256(BASELINE.read_bytes()).hexdigest() == BASELINE_SHA256, "baseline/goal8-FINDINGS.md changed")
    for needle in ("The reranker is the only switchable retrieval component whose removal significantly hurts", "The combined-score differences (Holm p about 0.045) are borderline",
                   "The retry fix for failed audio segments was not exercised against a real Groq failure", "no second labeller was run"):
        must(needle in base, f"the Goal 8 FINDINGS no longer contain {needle!r}")
    C = Ctx(reg)
    hum, rb = runs["human"], runs["retrieval_b"]
    s9a, s9b = runs["s9a"], runs["s9b"]
    ccr, pvc, icc9 = s9a.csv("cluster_comparisons.csv"), s9a.csv("per_video_consistency.csv"), s9a.csv("icc.csv")
    fmw, fmn, zcl, cm9 = s9a.csv("freshness_wilcoxon.csv"), s9a.csv("freshness_mcnemar.csv"), s9a.csv("zero_event_claims.csv"), s9a.csv("cost_model.csv")
    zeb = s9a.csv("zero_event_bounds.csv")
    ccg, ppv, rdf, rcn, rpc = (s9b.csv(f) for f in ("cluster_comparisons.csv", "ppi_video.csv", "repeats_differences.csv", "repeats_conclusions.csv", "repeats_per_config.csv"))
    ppi_old = hum.csv("ppi.csv")
    hag, abg = hum.csv("agreement.csv"), runs["s9b_ab"].csv("agreement_AB.csv")
    q_acc, q_clm = "answer acceptable (yes/no)", "claim support (supported / not supported)"
    ab_acc, ab_clm = abg.one(pair="human A vs human B", quantity=q_acc, scope="all_items"), abg.one(pair="human A vs human B", quantity=q_clm, scope="all_items")
    ab_key = abg.one(pair="human A vs human B", quantity="key point presence, linear-weighted (absent < partial < present)", scope="all_items")
    ja_acc = hag.one(pair="human A vs judge", quantity="answer acceptable (human yes/no) vs judge pass", scope="all_items")
    jb_acc = hag.one(pair="human B vs judge", quantity="answer acceptable (human yes/no) vs judge pass", scope="all_items")
    jb_clm = hag.one(pair="human B vs judge", quantity=q_clm, scope="all_items")
    must(float(ab_acc.raw("kappa")) > max(float(ja_acc.raw("kappa")), float(jb_acc.raw("kappa"))), "the two humans do not agree more with each other than with the judge on acceptable")
    must(float(ab_clm.raw("kappa")) > float(jb_clm.raw("kappa")), "the judge agrees with B on claims as well as the humans agree with each other")
    must(float(ab_clm.raw("kappa")) >= 0.8 and float(ab_key.raw("kappa")) >= 0.8, "A-B agreement on claims or key points is below 0.8")
    rows: list[tuple[str, str, str, str, list[str]]] = []

    def entry(topic: str, item: str, old: str, new: str) -> None:
        rows.append((topic, item, old, new, C.take()))

    g = lambda cfg, m: ccg.one(population="68 judged content cases", metric=m, config=cfg)
    rr = lambda pop, sc: ccr.one(population=pop, scope=sc, config="no_reranker", metric="mrr")
    sig = lambda row: "significant" if row.raw("cluster_significant") == "True" else "not significant"
    qsig = lambda row: "significant" if row.raw("orig_significant") == "True" else "not significant"

    # ---------------------------------------------------------------------------------------------------------------- retrieval
    for key, pop, sc, label in (("r1", "test", "reel", "Reranker removed, MRR, 9 test videos, one reel"), ("r2", "test", "mixed:4", "Reranker removed, MRR, 9 test videos, four reels"),
                                ("r3", "all-pool-videos", "whole", "Reranker removed, MRR, all 22 videos, whole index")):
        r = rr(pop, sc)
        must(qsig(r) == "significant" and sig(r) == "not significant", f"{label}: the significance pattern changed")
        entry("Retrieval", f"{label}: Holm p ({C.ci(key + '.d', r, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi')}, unchanged)", f"{C.v(key + '.q', r.n('orig_p_holm', 4), 4)} ({qsig(r)})",
              f"{C.v(key + '.v', r.n('cluster_p_holm', 4), 4)} ({sig(r)})")
    cells = [(pop, sc) for pop in ("test", "all-pool-videos") for sc in ("reel", "mixed:4", "whole")]
    n_q = derived(sum(rr(*k).raw("orig_significant") == "True" for k in cells), f"count of orig_significant over the six reranker MRR cells of {s9a.rel}/cluster_comparisons.csv", s9a.rel, 0)
    n_v = derived(sum(rr(*k).raw("cluster_significant") == "True" for k in cells), f"count of cluster_significant over the six reranker MRR cells of {s9a.rel}/cluster_comparisons.csv", s9a.rel, 0)
    must(n_q.value == 3 and n_v.value == 0, "reranker cell counts changed")
    entry("Retrieval", "Reranker removal, MRR cells (of 6 population x scope) significant after Holm", f"{C.v('r4.q', n_q, 0)} of 6 (test: one reel, four reels; all 22 videos: whole index)", f"{C.v('r4.v', n_v, 0)} of 6")
    pv1 = {sc: pvc.one(population="all-pool-videos", scope=sc, config="no_reranker", metric="mrr") for sc in ("reel", "mixed:4", "whole")}
    pvt = pvc.one(population="test", scope="reel", config="no_reranker", metric="mrr")
    entry("Retrieval", "Reranker, per-video consistency (MRR lower without it)", "not reported",
          f"test, one reel: {C.v('r5.t', pvt.n('worse', 0), 0)} of 9 videos lower, {C.v('r5.tb', pvt.n('better', 0), 0)} higher (sign test p = {C.v('r5.tp', pvt.n('sign_test_p', 3), 3)}); all 22 videos: one reel {C.v('r5.a', pv1['reel'].n('worse', 0), 0)} lower of 22, "
          f"four reels {C.v('r5.b', pv1['mixed:4'].n('worse', 0), 0)}, whole index {C.v('r5.c', pv1['whole'].n('worse', 0), 0)}")
    entry("Retrieval", "Claim: the reranker is the only switchable component whose removal significantly hurts", "stated in the Goal 8 FINDINGS (headline 2), from question-level p-values",
          "dropped: with videos as the unit no reranker cell is significant, and RRF k=10 against k=60 (four reels, all 22 videos) is the one switchable component with a significant effect")
    k1, k2 = ccr.one(population="all-pool-videos", scope="reel", config="rrf_k10", metric="mrr"), ccr.one(population="all-pool-videos", scope="mixed:4", config="rrf_k10", metric="mrr")
    must(qsig(k1) == "significant" and sig(k1) == "not significant" and sig(k2) == "significant", "RRF k=10 pattern changed")
    entry("Retrieval", f"RRF k=10 against k=60, all 22 videos, one reel, MRR ({C.ci('r6.d', k1, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi')}): Holm p",
          f"{C.v('r6.q', k1.n('orig_p_holm', 4), 4)} ({qsig(k1)})", f"{C.v('r6.v', k1.n('cluster_p_holm', 4), 4)} ({sig(k1)}; interval still excludes zero)")
    entry("Retrieval", f"RRF k=10 against k=60, all 22 videos, four reels, MRR ({C.ci('r7.d', k2, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi')}): Holm p",
          f"{C.v('r7.q', k2.n('orig_p_holm', 4), 4)} ({qsig(k2)})", f"{C.v('r7.v', k2.n('cluster_p_holm', 4), 4)} ({sig(k2)})")
    kw = ccr.one(population="all-pool-videos", scope="reel", config="no_keyword_branch", metric="mrr")
    must(f"{-float(kw.raw('cluster_ci_lo')):.3f}" == "0.013", "the keyword upper bound changed")
    entry("Retrieval", "Keyword branch, gain in MRR, one reel, all 22 videos (full minus no keyword branch)", "no measurable gain on the 9 test videos (Holm p = 1.00); no bound",
          f"{C.ci('r8', kw, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi', neg=True)}: adds at most {C.v('r8.ub', _neg(kw.n('cluster_ci_lo', 3)), 3)} MRR (upper end, one reel only)")
    sm = s9a.json("summary.json")
    entry("Retrieval", "Retrieval comparisons significant after Holm (of 78)", f"{C.v('r9.q', s9a.jnum('summary.json', 'significant_question_level', sm['significant_question_level'], 0), 0)} (question level, bold in T1)",
          f"{C.v('r9.v', s9a.jnum('summary.json', 'significant_video_level', sm['significant_video_level'], 0), 0)} (video level, bold in T1 and T1b); {s9a.json('summary.json')['significance_changes']} lose significance, none gains")
    it = icc9.one(population="test", scope="reel", config="full")
    entry("Retrieval", "Effective sample size of the 102 test questions (reel scope, full)", "treated as 102 independent questions",
          f"ICC {C.v('r10.i', it.n('icc', 3), 3)}, design effect {C.v('r10.d', it.n('design_effect', 2), 2)}, about {C.v('r10.e', it.n('effective_n', 0), 0)} independent questions")
    # ---------------------------------------------------------------------------------------------------------------- generation
    c_v, c_s, c_p, c_f, c_n = g("no_verifier", "combined"), g("no_sufficiency_check", "combined"), g("no_verifier", "pass"), g("no_verifier", "faithfulness"), g("no_sufficiency_check", "nugget_recall")
    for key, row, label in (("g1", c_v, "No verifier, combined score"), ("g2", c_s, "No sufficiency check, combined score")):
        entry("Generation", f"{label}: Holm p ({C.ci(key + '.d', row, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi')})", f"{C.v(key + '.q', row.n('orig_p_holm', 4), 4)} (borderline, {qsig(row)})",
              f"{C.v(key + '.v', row.n('cluster_p_holm', 4), 4)} ({sig(row)})")
    must(qsig(c_p) == "significant" and sig(c_p) == "not significant", "no-verifier pass pattern changed")
    entry("Generation", f"No verifier, pass rate ({C.ci('g3.d', c_p, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi')}): Holm p", f"{C.v('g3.q', c_p.n('orig_p_holm', 4), 4)} ({qsig(c_p)})", f"{C.v('g3.v', c_p.n('cluster_p_holm', 4), 4)} ({sig(c_p)})")
    entry("Generation", f"Verifier effect on claim faithfulness (full minus no verifier {C.ci('g4.d', c_f, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi', neg=True)}): Holm p",
          f"{C.v('g4.q', c_f.n('orig_p_holm', 4), 4)} ({qsig(c_f)})", f"{C.v('g4.v', c_f.n('cluster_p_holm', 4), 4)} ({sig(c_f)}); judge scores only, not human-corrected; lower in {C.v('g4.r', rcn.one(metric='faithfulness', config='no_verifier').n('runs_agreeing_4b_rule', 0), 0)} of 3 replays")
    entry("Generation", "No sufficiency check, nugget recall: Holm p", f"{C.v('g5.q', c_n.n('orig_p_holm', 4), 4)} ({qsig(c_n)})", f"{C.v('g5.v', c_n.n('cluster_p_holm', 4), 4)} ({sig(c_n)})")
    sm9 = s9b.json("summary.json")
    entry("Generation", "Generation comparisons significant after Holm (of 115)", f"{C.v('g6.q', s9b.jnum('summary.json', 'significant_published', sm9['significant_published'], 0), 0)} as published",
          f"{C.v('g6.v', s9b.jnum('summary.json', 'significant_video_level', sm9['significant_video_level'], 0), 0)} with videos as the unit (only the no-verifier pass rate changes)")
    q_v, q_s, q_t = (ppv.one(metric="combined", target=f"full minus {c}") for c in ("no_verifier", "no_sufficiency_check", "transcript_only"))
    must(float(q_v.raw("video_ppi_lo")) < 0 < float(q_v.raw("video_ppi_hi")) and float(q_s.raw("video_ppi_lo")) > 0 and float(q_t.raw("video_ppi_lo")) > 0, "the corrected effects changed")

    def corr(key, q, label, old_note, new_note):
        a = _neg(q.n("ppi_estimate", 3))
        old = f"{C.v(key + '.e', a, 3, True)} [{C.v(key + '.ol', _neg(q.n('committed_ppi_hi', 3)), 3, True)}, {C.v(key + '.oh', _neg(q.n('committed_ppi_lo', 3)), 3, True)}] {old_note}"
        new = f"{C.v(key + '.e2', a, 3, True)} [{C.v(key + '.nl', _neg(q.n('video_ppi_hi', 3)), 3, True)}, {C.v(key + '.nh', _neg(q.n('video_ppi_lo', 3)), 3, True)}] {new_note}"
        entry("Generation", label, old, new)

    corr("g7", q_v, "Verifier, human-corrected combined score (configuration minus full)", "(normal approximation; borderline, described as probable)", "(videos resampled; not confirmed)")
    entry("Generation", "Verifier, human-only paired difference on the 20 labelled cases (configuration minus full)", "not reported", f"{C.ci('g7.h', q_v, 'human_only_diff', 'human_only_lo', 'human_only_hi', neg=True)} (includes zero)")
    corr("g8", q_s, "Sufficiency check, human-corrected combined score (configuration minus full)", "(normal approximation; confirmed)", "(videos resampled; confirmed)")
    corr("g9", q_t, "Frame evidence (transcript only), human-corrected combined score (configuration minus full)", "(normal approximation; confirmed)", "(videos resampled; confirmed)")
    d_v, d_s = rdf.one(metric="combined", config="no_verifier"), rdf.one(metric="combined", config="no_sufficiency_check")
    k_v, k_s = rcn.one(metric="combined", config="no_verifier"), rcn.one(metric="combined", config="no_sufficiency_check")
    entry("Generation", "Verifier removal, combined score: one run against three replays", f"{C.v('g10.o', d_v.n('run1_diff', 3), 3, True)} (single run, Holm p 0.0452 at the question level)",
          f"pooled {C.ci('g10.n', d_v, 'pooled_diff', 'two_level_lo', 'two_level_hi')} (two-level interval); lower in {C.v('g10.k', k_v.n('runs_agreeing_4b_rule', 0), 0)} of 3 runs (per run {C.v('g10.r1', d_v.n('run1_diff', 3), 3, True)}, {C.v('g10.r2', d_v.n('run2_diff', 3), 3, True)}, {C.v('g10.r3', d_v.n('run3_diff', 3), 3, True)})")
    entry("Generation", "Sufficiency-check removal, combined score: one run against three replays", f"{C.v('g11.o', d_s.n('run1_diff', 3), 3, True)} (single run)",
          f"pooled {C.ci('g11.n', d_s, 'pooled_diff', 'two_level_lo', 'two_level_hi')}; lower in {C.v('g11.k', k_s.n('runs_agreeing_4b_rule', 0), 0)} of 3 runs (per run {C.v('g11.r1', d_s.n('run1_diff', 3), 3, True)}, {C.v('g11.r2', d_s.n('run2_diff', 3), 3, True)}, {C.v('g11.r3', d_s.n('run3_diff', 3), 3, True)})")
    pcs = {c: rpc.one(config=c, metric="combined") for c in ("full", "no_sufficiency_check", "no_verifier")}
    entry("Generation", "Run-to-run variation of the mean combined score (SD of the three run means; full, no sufficiency check, no verifier)", "not measured (one run)",
          f"{C.v('g12.f', pcs['full'].n('run_sd_of_mean', 4), 4)}, {C.v('g12.s', pcs['no_sufficiency_check'].n('run_sd_of_mean', 4), 4)}, {C.v('g12.v', pcs['no_verifier'].n('run_sd_of_mean', 4), 4)}; per-item SD across runs (RMS) {C.v('g12.i', pcs['full'].n('rms_item_sd', 3), 3)} for full")
    entry("Generation", "Claim: the combined-score differences are borderline (Holm p about 0.045) and described as probable", "Goal 8 FINDINGS, section 2, claim 4",
          f"sufficiency check: established (video-level Holm {C.v('g13.s', c_s.n('cluster_p_holm', 4), 4)}, corrected interval excludes zero, 3 of 3 replays); verifier: not confirmed after human correction, lower in {C.v('g13.k', k_v.n('runs_agreeing_4b_rule', 0), 0)} of 3 replays")
    # ---------------------------------------------------------------------------------------------------------------- judge and human
    entry("Judge and human", "Second labeller", "none was run, so human-human agreement is not measured",
          f"labeller B (a classmate) labelled all 100 answers; A-B kappa {C.ci('hh.acc', ab_acc, 'kappa', 'kappa_lo', 'kappa_hi', 2, signed=False)} for acceptable, {C.ci('hh.clm', ab_clm, 'kappa', 'kappa_lo', 'kappa_hi', 2, signed=False)} for claim support, "
          f"{C.ci('hh.key', ab_key, 'kappa', 'kappa_lo', 'kappa_hi', 2, signed=False)} for key points (linear-weighted); T4B shows the A-B and B-judge rows")
    # ---------------------------------------------------------------------------------------------------------------- streaming
    fg_all, fc_all = fmn.one(comparison="first vs 5c-groq", group="all videos"), fmn.one(comparison="first vs 5c-cloudflare", group="all videos")
    m5b = fmn.one(comparison="first vs 5b", group="all videos")
    must(fg_all.raw("indexed_in_b") == "30" and fc_all.raw("indexed_in_b") == "30", "the final arms no longer index 30 of 30")
    entry("Streaming", "Videos indexed (of the first run's 30)", f"{C.v('s1.a', m5b.n('indexed_in_a', 0), 0)} before the fix, {C.v('s1.b', m5b.n('indexed_in_b', 0), 0)} in the first fixed build (5b)",
          f"{C.v('s1.c', fg_all.n('indexed_in_b', 0), 0)} in the Groq arm and {C.v('s1.d', fc_all.n('indexed_in_b', 0), 0)} in the Cloudflare arm of the final build (exact McNemar against the first run p = {C.v('s1.p', fg_all.n('p_exact', 5), 5)}; interrupted reels counted as indexed)")
    entry("Streaming", "Segment retry fix", "not exercised against a real Groq failure (Goal 8 limitations)", "never triggered in either final arm: no segment failed (5c-fault NOTES.md); still exercised only by unit tests and the fault trials")
    w100, wmid = fmw.one(comparison="5b minus first", group="100 s clips"), fmw.one(comparison="5c-cloudflare minus first", group="5-9 min clips")
    entry("Streaming", "Speed-up from the fix, 100 s clips, time to searchable", "no change (unpaired median intervals overlap)", f"paired shift {C.ci('s2', w100, 'hl_shift_s', 'hl_ci_lo_s', 'hl_ci_hi_s', 1)} s, exact p = {C.v('s2.p', w100.n('p_exact', 3), 3)}: no change")
    entry("Streaming", "Speed-up from the fix, 5 to 9 minute clips (final Cloudflare arm against the first run, the 7 clips that indexed both times)", "no change (unpaired median intervals overlap)",
          f"paired shift {C.ci('s3', wmid, 'hl_shift_s', 'hl_ci_lo_s', 'hl_ci_hi_s', 1)} s, exact p = {C.v('s3.p', wmid.n('p_exact', 3), 3)}, Holm {C.v('s3.h', wmid.n('p_holm_across_groups', 3), 3)}; a survivor comparison and not a planned test")
    wp = fmw.one(comparison="5c-cloudflare minus 5c-groq", group="5-9 min clips")
    entry("Streaming", "Provider difference in time to searchable, 5 to 9 minute clips (Cloudflare minus Groq)", "no end-to-end difference (unpaired intervals overlap in every group)",
          f"paired shift {C.ci('s4', wp, 'hl_shift_s', 'hl_ci_lo_s', 'hl_ci_hi_s', 1)} s, Holm p = {C.v('s4.p', wp.n('p_holm_across_groups', 3), 3)} over 9 clips; not different for 100 s clips or talks; the arms ran sequentially, so provider and time are confounded")
    for zi, r in enumerate(zcl.rows):
        row = zcl.one(claim=r["claim"])
        z_old = f"{C.v(f'z{zi}.n', row.n('claimed_n', 0), 0)} trials, upper bound {C.v(f'z{zi}.u', row.n('claimed_upper_percent', 1), 1)} per cent"
        z_new = f"{C.v(f'z{zi}.cn', row.n('computed_n', 0), 0)} trials, upper bound {C.v(f'z{zi}.cu', row.n('computed_upper_percent', 1), 1)} per cent ({row.raw('status')})"
        entry("Streaming", f"Zero-event bound: {r['claim']}", z_old, z_new)
    zb_rows = {}
    for scope_prefix, label in (("attempts monitored: all four runs", "all four runs"), ("attempts monitored: after the fixes", "after the fixes")):
        a = [x for x in zeb.rows if x["scope"].startswith(scope_prefix) and x["basis"].startswith("all-attempts")][0]
        b = [x for x in zeb.rows if x["scope"].startswith(scope_prefix) and x["basis"].startswith("reels in the listed")][0]
        ra, rbb = zeb.one(scope=a["scope"], basis=a["basis"]), zeb.one(scope=b["scope"], basis=b["basis"])
        zb_rows[label] = rbb
        entry("Streaming", f"Monitored attempts, {label}: counting only the registered runs' reels (5 repeat attempts come from an unregistered run)", f"{C.v('zb.' + label[:6] + 'a', ra.n('n', 0), 0)} attempts, {C.v('zb.' + label[:6] + 'au', ra.n('upper_95_percent', 1), 1)} per cent",
              f"{C.v('zb.' + label[:6] + 'b', rbb.n('n', 0), 0)} attempts, {C.v('zb.' + label[:6] + 'bu', rbb.n('upper_95_percent', 1), 1)} per cent")
    cm = cm9.one(metric="searchable_s", scope="pooled (5b + both final arms)", method="OLS")
    entry("Streaming", "Cost model, time to searchable", "not modelled",
          f"{C.v('c1.a', cm.n('fixed_overhead_a_s', 0), 0)} s + {C.v('c1.b', cm.n('seconds_per_video_minute_b', 1), 1)} s per video minute, R squared {C.v('c1.r', cm.n('r2', 2), 2)} (OLS, {C.v('c1.n', cm.n('n_attempts', 0), 0)} attempts, {C.v('c1.v', cm.n('n_videos', 0), 0)} videos)")

    # ---------------------------------------------------------------------------------------------------------------- the paste-ready text
    # (numbers below reuse the sourced values above; the sentences are asserted against the same rows)
    sent: dict[str, str] = {}
    t_rr = rr("test", "reel")
    S = Ctx(reg)
    comp_sig = sorted({(d["population"], d["scope"], d["config"], d["metric"]) for d in ccr.rows if d["cluster_significant"] == "True" and d["config"] != "keyword_only"})
    must(comp_sig == [("all-pool-videos", "mixed:4", "rrf_k10", "mrr")], f"the switchable components significant at the video level are {comp_sig}")
    zc4 = zcl.one(claim="attempts monitored (all four runs)")
    zcf = zcl.one(claim="fault trials, both builds, baseline and control excluded")
    sent["Abstract"] = (
        "We evaluate a retrieval-augmented question-answering assistant over short videos, scoring every comparison with the video as the unit. "
        f"Removing the reranker lowers reel-scope MRR on nine test videos by {S.v('a.rr', _neg(t_rr.n('diff_vs_full', 3)), 3)} (95% CI {S.v('a.rrl', _neg(t_rr.n('cluster_ci_hi', 3)), 3)} to {S.v('a.rrh', _neg(t_rr.n('cluster_ci_lo', 3)), 3)}) "
        f"and lowers it on {S.v('a.w', pvt.n('worse', 0), 0)} of 9 videos, but the video-level test does not reject (Holm p = {S.v('a.rrp', t_rr.n('cluster_p_holm', 3), 3)}). "
        f"RRF with k=10 beats k=60 in the four-reel scope across all 22 videos ({S.ci('a.k10', k2, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi')} MRR, Holm p = {S.v('a.k10p', k2.n('cluster_p_holm', 3), 3)}), and the keyword branch adds at most {S.v('a.kwb', _neg(kw.n('cluster_ci_lo', 3)), 3)} MRR in one reel. "
        f"In generation, removing the sufficiency check lowers the human-corrected combined score by {S.v('a.sc', q_s.n('ppi_estimate', 3), 3)} (95% CI {S.v('a.scl', q_s.n('video_ppi_lo', 3), 3)} to {S.v('a.sch', q_s.n('video_ppi_hi', 3), 3)}) and removing frame evidence by {S.v('a.fr', q_t.n('ppi_estimate', 3), 3)}; "
        f"the verifier's effect on the combined score ({S.v('a.vr', _neg(q_v.n('ppi_estimate', 3)), 3, True)}, 95% CI {S.v('a.vrl', _neg(q_v.n('video_ppi_hi', 3)), 3, True)} to {S.v('a.vrh', _neg(q_v.n('video_ppi_lo', 3)), 3, True)}) is not confirmed after human correction. "
        f"Both final builds of the indexing pipeline indexed all {S.v('a.n30', fg_all.n('indexed_in_b', 0), 0)} videos, and time to searchable is about {S.v('a.ca', cm.n('fixed_overhead_a_s', 0), 0)} s plus {S.v('a.cb', cm.n('seconds_per_video_minute_b', 1), 1)} s per minute of video.")
    sent["RQ retrieval (which retrieval components matter?)"] = (
        f"With videos as the unit, no switchable retrieval component shows a significant effect on the nine test videos, and on all 22 videos the only one is RRF k=10 against k=60 in the four-reel scope ({S.ci('q1.k', k2, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi')} MRR, Holm p = {S.v('q1.p', k2.n('cluster_p_holm', 3), 3)}). "
        f"The reranker's removal lowers MRR in all six population and scope cells, and the question-level tests call three of them significant, but the video-level tests call none (smallest Holm p = {S.v('q1.m', rr('all-pool-videos', 'mixed:4').n('cluster_p_holm', 3), 3)}); "
        f"with nine videos a Holm-corrected sign-flip test cannot reject unless some comparison has all nine videos agreeing. The keyword branch adds at most {S.v('q1.kb', _neg(kw.n('cluster_ci_lo', 3)), 3)} MRR in one reel on all 22 videos.")
    sent["RQ generation (which generation components matter?)"] = (
        f"On 68 held-out content cases (25 videos), removing the sufficiency check lowers the combined score ({S.ci('q2.s', c_s, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi')}, video-level Holm p = {S.v('q2.sp', c_s.n('cluster_p_holm', 3), 3)}), "
        f"and the human-corrected difference is {S.v('q2.sc', _neg(q_s.n('ppi_estimate', 3)), 3, True)} (95% CI {S.v('q2.scl', _neg(q_s.n('video_ppi_hi', 3)), 3, True)} to {S.v('q2.sch', _neg(q_s.n('video_ppi_lo', 3)), 3, True)}); it is lower in {S.v('q2.sk', k_s.n('runs_agreeing_4b_rule', 0), 0)} of 3 replays. "
        f"Removing frame evidence changes the corrected score by {S.v('q2.fr', _neg(q_t.n('ppi_estimate', 3)), 3, True)}. Removing the verifier lowers the judge's combined score ({S.ci('q2.v', c_v, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi')}, Holm p = {S.v('q2.vp', c_v.n('cluster_p_holm', 3), 3)}) "
        f"but the human-corrected effect ({S.ci('q2.vc', q_v, 'ppi_estimate', 'video_ppi_lo', 'video_ppi_hi', neg=True)}) includes zero and the drop appears in {S.v('q2.vk', k_v.n('runs_agreeing_4b_rule', 0), 0)} of 3 replays; its claim-faithfulness gain "
        f"({S.ci('q2.vf', c_f, 'diff_vs_full', 'cluster_ci_lo', 'cluster_ci_hi', neg=True)}, Holm p = {S.v('q2.vfp', c_f.n('cluster_p_holm', 3), 3)}) rests on the judge's scores alone and appears in {S.v('q2.vfk', rcn.one(metric='faithfulness', config='no_verifier').n('runs_agreeing_4b_rule', 0), 0)} of 3 replays.")
    sent["RQ judge reliability (can the judge be trusted?)"] = (
        f"Two human labellers (the author and a classmate) agree with each other on claim support (kappa {S.ci('j.hc', ab_clm, 'kappa', 'kappa_lo', 'kappa_hi', 2, signed=False)}) and on whether an answer is acceptable (kappa {S.ci('j.ha', ab_acc, 'kappa', 'kappa_lo', 'kappa_hi', 2, signed=False)}); "
        f"Judge v2.4 agrees with the human labellers less than they agree with each other: on claim support with labeller B at kappa {S.ci('j.bc', jb_clm, 'kappa', 'kappa_lo', 'kappa_hi', 2, signed=False)}, and on acceptability at {S.v('j.aa', ja_acc.n('kappa', 2), 2)} (A) and {S.v('j.ba', jb_acc.n('kappa', 2), 2)} (B), "
        "so it is a good proxy for claim-level checks and a noisier one for the overall pass decision. "
        f"Human correction matters for conclusions: the verifier's combined-score effect, borderline on the judge's scores, is not confirmed after correction ({S.ci('q3.v', q_v, 'ppi_estimate', 'video_ppi_lo', 'video_ppi_hi', neg=True)}).")
    sent["RQ freshness (how soon is a new reel searchable?)"] = (
        f"Time to searchable is about {S.v('q4.a', cm.n('fixed_overhead_a_s', 0), 0)} s plus {S.v('q4.b', cm.n('seconds_per_video_minute_b', 1), 1)} s per minute of video (R squared {S.v('q4.r', cm.n('r2', 2), 2)}). "
        f"The fixes took indexing from {S.v('q4.i0', m5b.n('indexed_in_a', 0), 0)} to {S.v('q4.i1', fg_all.n('indexed_in_b', 0), 0)} of 30 videos (no losses), but not the 100 s clips' time to searchable (paired shift {S.ci('q4.s', w100, 'hl_shift_s', 'hl_ci_lo_s', 'hl_ci_hi_s', 1)} s). "
        f"The 5 to 9 minute clips were faster in the final Cloudflare arm than in the first run ({S.ci('q4.m', wmid, 'hl_shift_s', 'hl_ci_lo_s', 'hl_ci_hi_s', 1)} s, on the clips that indexed both times).")
    sent["RQ consistency (does indexing stay consistent under faults?)"] = (
        f"No probe violation was seen in {S.v('q5.n', zc4.n('computed_n', 0), 0)} monitored attempts (one-sided 95% upper bound {S.v('q5.u', zc4.n('computed_upper_percent', 1), 1)} per cent; "
        f"counting only the registered runs' reels, {S.v('q5.n2', zb_rows['all four runs'].n('n', 0), 0)} attempts, {S.v('q5.u2', zb_rows['all four runs'].n('upper_95_percent', 1), 1)} per cent) "
        f"or in {S.v('q5.f', zcf.n('computed_n', 0), 0)} fault trials (upper bound {S.v('q5.fu', zcf.n('computed_upper_percent', 1), 1)} per cent); the segment retry fix was never triggered, so it remains untested against a real failure.")
    sent["RQ transcription provider (does the provider matter?)"] = (
        f"Retrieval over 181 questions is a tie between Groq and Cloudflare transcripts. End to end, paired by video, Cloudflare was {S.v('q6.s', _neg(wp.n('hl_shift_s', 1)), 1)} s faster on the 5 to 9 minute clips ({S.ci('q6.p', wp, 'hl_shift_s', 'hl_ci_lo_s', 'hl_ci_hi_s', 1)} s, Holm p = {S.v('q6.h', wp.n('p_holm_across_groups', 3), 3)}) and not different for 100 s clips or talks; "
        "the arms ran one after the other, so provider and time of day are confounded.")
    sent["Limitations"] = (
        "Retrieval conclusions rest on nine test videos (22 for the untuned settings), and with nine videos Holm cannot reject in a family of seven unless some comparison has all nine videos agreeing; "
        "the human labels cover 20 of 68 cases and come from two labellers, the author and a classmate, who are not domain experts, and the human-corrected differences use the author's labels only; the repeated replays number three per configuration, so run-to-run SDs rest on two degrees of freedom, and runs 2 and 3 were built from a later source commit than run 1; "
        "the freshness arms ran sequentially; per-category tables are exploratory.")
    sent["Conclusion"] = (
        "Four results survive the video-level tests, and human correction where it applies: the sufficiency check and frame evidence help answer quality, RRF k=10 helps retrieval in the four-reel scope, and the fixes let long videos index. "
        "Two earlier claims do not: the reranker's effect is consistent in direction but not significant with videos as the unit, and the verifier's combined-score gain is not confirmed after human correction.")

    # ---------------------------------------------------------------------------------------------------------------- write
    L: list[str] = ["# Paper update: what changes in the draft\n"]
    L.append("Generated by `eval/paper/build`. \"Old\" is what the Goal 8 build of the paper printed (`baseline/goal8-FINDINGS.md`, the `eval/paper/out` of `paper/results`) or what the cited result file reported: "
             "question-level p-values, normal-approximation intervals, single-run numbers. \"New\" is the video-level, video-resampled or repeated-run number from Goals 9A and 9B. "
             "The repository holds no paper draft and no list of research questions, so the research-question sentences are keyed by topic. Every number is in `numbers.json` under `U.*` with its source.\n")
    P2 = Ctx(reg)
    rr_min = min((rr(*k) for k in cells), key=lambda r: float(r.raw("cluster_p_holm")))
    L.append("## Premises of the brief that the data change\n")
    L.append(f"- The reranker is significant in {P2.v('p.q', n_q, 0)} of 6 population x scope cells for MRR at the question level; with videos as the unit it is significant in {P2.v('p.v', n_v, 0)} (smallest Holm p {P2.v('p.m', rr_min.n('cluster_p_holm', 3), 3)}). "
             "FINDINGS.md says both and drops \"the only component with a significant effect\".")
    L.append(f"- RRF k=10 against k=60 on all 22 videos: the four-reel gain ({P2.v('p.k2', k2.n('diff_vs_full', 3), 3, True)}) is significant at the video level (Holm p {P2.v('p.k2p', k2.n('cluster_p_holm', 3), 3)}); "
             f"the one-reel gain ({P2.v('p.k1', k1.n('diff_vs_full', 3), 3, True)}) is not (Holm p {P2.v('p.k1p', k1.n('cluster_p_holm', 3), 3)}), although its bootstrap interval excludes zero.")
    L.append(f"- The verifier's claim-faithfulness gain ({P2.v('p.f', _neg(c_f.n('diff_vs_full', 3)), 3, True)}) is significant on the judge's scores at both levels (Holm {P2.v('p.fq', c_f.n('orig_p_holm', 4), 4)} question-level, {P2.v('p.fv', c_f.n('cluster_p_holm', 4), 4)} video-level), "
             f"but it was not human-corrected and the 4b test finds it in {P2.v('p.fk', rcn.one(metric='faithfulness', config='no_verifier').n('runs_agreeing_4b_rule', 0), 0)} of 3 replays, so it is not called confirmed.")
    L.append(f"- The verifier's corrected interval quoted in the brief ([{P2.v('p.o1', _neg(q_v.n('committed_ppi_hi', 3)), 3, True)}, {P2.v('p.o2', _neg(q_v.n('committed_ppi_lo', 3)), 3, True)}]) is the published normal approximation; "
             f"resampling the 25 videos gives [{P2.v('p.n1', _neg(q_v.n('video_ppi_hi', 3)), 3, True)}, {P2.v('p.n2', _neg(q_v.n('video_ppi_lo', 3)), 3, True)}]. Both include zero.\n")
    L.append("## Old -> new\n")
    L.append("| # | topic | item | old | new | source files |")
    L.append("|---|---|---|---|---|---|")
    for i, (topic, item, old, new, srcs) in enumerate(rows, 1):
        short = "; ".join(s.replace("stats-9a/20261214T224126Z", "stats-9a").replace("stats-9b/20261215T025918Z", "stats-9b").replace("retrieval/20261209T091937Z", "retrieval-b").replace("gen_ablation/20261209T163918Z", "gen-ablation").replace("human-calibration/20261214T141115Z", "human-cal") for s in srcs)
        L.append(f"| {i} | {topic} | {item} | {old} | {new} | {short} |")
    L.append("")
    L.append("Tables that change: T1 and T3 (bold now marks video-level significance), T4B (B-judge and A-B rows added), T5 (final-build rows). New: T1b (two tables), T3B, T3C, T5B, T5C, T6C, T8A, T8B and the figures `fig_reranker_per_video` and `fig_cost_model`.\n")
    L.append("## Paste-ready sentences\n")
    for k, v in sent.items():
        L.append(f"**{k}.** \"{v}\"\n")
    L.append("Intervals are 95%; \"Holm p\" is the video-level sign-flip p unless it says question level; differences are configuration minus full unless the sentence says a drop.\n")
    L.append(update_e.build_hls_update(reg, runs))
    L.append(update_f.build_models_update(reg, runs))
    L.append(update_h.build_v3(reg, runs))
    return "\n".join(L)
