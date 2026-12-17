"""Tables added with Goal 12 (model audit): T12 (answer models), T12B and T12C (their paired tests), T12D (development comparisons recomputed),
T13 (embedding and reranker models), T13B (their paired tests), T13C (size, speed, latency)."""
from __future__ import annotations

from paperlib import CI, NA, Lab, Num, Table, derived, use

ANSWER_MODELS = [("llama33_70b", "Llama 3.3 70B (production)"), ("scout", "Llama 4 Scout 17B-16E"), ("gpt_oss_120b", "gpt-oss-120b (reasoning effort low)"), ("gemma_e2b", "Gemma 4 E2B, local")]
CONFIGS = [("full", "full"), ("no_sufficiency_check", "no sufficiency check")]
METRICS_A = ["combined", "nugget recall", "faithfulness", "false abstention", "abstention recall"]
SCOPE_LABEL = {"reel": "one reel (gold reel only)", "mixed4": "mixed: gold reel and up to four others", "whole": "whole library (315 reels, 4,625 chunks)"}
RANK_LABEL = [("dense_bge_m3", "BGE-M3 dense, no reranker"), ("dense_e5_large", "multilingual-e5-large dense, no reranker"),
              ("dense_bge_m3__mmarco", "BGE-M3 + mMARCO MiniLM reranker (production)"), ("dense_bge_m3__bge_reranker", "BGE-M3 + bge-reranker-v2-m3")]


def _ci(row, v, lo, hi, digits=3, ci_digits=2, bold=False, rate=True) -> CI:
    return CI(row.n(v, digits, rate), row.n(lo, ci_digits, rate), row.n(hi, ci_digits, rate), bold, digits, ci_digits)


def _dci(row, digits=3, ci_digits=2) -> CI:
    return CI(row.n("diff", digits), row.n("lo", ci_digits), row.n("hi", ci_digits), bool(int(row.raw("significant"))) if row.has("significant") and row.raw("significant") != "" else False, digits, ci_digits)


# ------------------------------------------------------------------------------------------------------------------------------ T12
def t12_answer_models(reg, runs) -> Table:
    run = runs["models_answers"]
    cells = run.csv("answer_cells.csv")
    cols = ["Answer model", "Sufficiency check", "Combined", "Nugget recall", "Faithfulness", "False abstention", "Abstention recall", "Refusal rate", "Answer length (chars)", "Latency p50 (s)", "p95 (s)", "USD per 1,000 drafted answers"]
    first = cells.one(arm="llama33_70b", config="full")
    nc = use(reg, "T12.n.content", first.n("content_cases", 0), 0)
    na = use(reg, "T12.n.abst", first.n("abstention_cases", 0), 0)
    fr = {a: use(reg, f"T12.fallback.{a}", cells.one(arm=a, config="no_sufficiency_check").n("fallback_replies_content", 0), 0) for a, _ in ANSWER_MODELS}
    fb = use(reg, "T12.fallbacks", derived(sum(float(r["hosted_fallbacks"]) for r in cells.rows), f"{run.rel}/answer_cells.csv sum of hosted_fallbacks", run.rel, 0), 0)
    note = (rf"Fixture replay of the production answer workflow on the held-out cases: {nc} content questions and {na} questions with no answer in the video, both configurations run for each model. Only the model that drafts the answer changes "
            r"(the role the hosted model serves in production); sufficiency, verifier, citation and routing steps all run on the local Gemma 4 E2B. Judge v2.4 (claude-haiku-4-5-20251001, temperature 0) with the frozen nuggets. "
            r"Combined, nugget recall and faithfulness (answered cases) are means with a 95\% interval that resamples whole videos. False abstention is the share of content questions refused; abstention recall the share of no-answer questions refused; "
            r"refusal rate the share of all cases refused; answer length the median number of characters of the answers to content questions (nugget recall rewards longer answers). Latency is the case's wall time in the replay (hosted models: Cloudflare Workers AI; the arms ran one after another and partly while a CPU embedding job ran on the same machine, so latency compares orders of magnitude only). "
            rf"Cost: the host's list prices (Cloudflare Workers AI pricing page, read 2026-12-17) times the tokens each arm used, divided by the number of cases that reached the hosted answer call (the neuron totals the host returned give the same figure to within 1\%); the local model has no per-call price. Without the sufficiency check, content questions that ended in the workflow's fixed fallback reply (the draft failed the evidence contract twice): Llama 3.3 70B {fr['llama33_70b']}, Scout {fr['scout']}, gpt-oss-120b {fr['gpt_oss_120b']}, Gemma {fr['gemma_e2b']} (with the check on, none). Calls that fell back to the local model: {fb}. In the full configuration the 18 quote and multi-source questions are answered without the drafting model, so the models differ on 50 of the 68. Source: models answers \texttt{{answer\_cells.csv}}.")
    t = Table("T12", "Answer models in the fixture replay: quality, refusals, latency and cost.", cols, "llcccccccccc", reg, note, wide=True)
    for arm, label in ANSWER_MODELS:
        t.span(label)
        for cfg, clabel in CONFIGS:
            r = cells.one(arm=arm, config=cfg)
            usd = _cost(r)
            t.add_row(f"{arm}.{cfg}", [Lab(label.split(" (")[0]), Lab(clabel), _ci(r, "combined", "combined_lo", "combined_hi"), _ci(r, "nugget_recall", "nugget_recall_lo", "nugget_recall_hi"),
                                       _ci(r, "faithfulness", "faithfulness_lo", "faithfulness_hi"), r.n("false_abstention", 3, True), r.n("abstention_recall", 3, True), r.n("refusal_rate", 3, True),
                                       r.n("answer_chars_p50", 0), r.n("latency_p50_s", 1), r.n("latency_p95_s", 1), usd])
    return t


def _cost(r):
    if r.raw("hosted_model").startswith("local"):
        return r.na("no per-call price", "hosted_model")
    return r.n("usd_per_1000_answers_by_tokens", 2)


def _contrast_table(reg, runs, tid, caption, note, rows_spec, group) -> Table:
    run = runs["models_answers"]
    con = run.csv("answer_contrasts.csv")
    cols = ["Contrast", "Metric", "Cases", "Videos", "Difference [95\\% CI]", "p (sign-flip / McNemar)", "Holm p", "MDE"]
    t = Table(tid, caption, cols, "llccccc" + "c", reg, note, wide=True)
    last = None
    for contrast, config, label in rows_spec:
        if label != last:
            t.span(label)
            last = label
        for m in METRICS_A:
            rows = con.where(group=group, contrast=contrast, config=config, metric=m)
            if not rows:
                continue
            r = rows[0]
            pcol = "p_mcnemar" if r.has("p_mcnemar") else "p_flip"
            t.add_row(f"{contrast}.{config}.{m}", [Lab(contrast.split(":")[0].replace(" vs llama33_70b", "") if group == "model" else contrast.split(":")[0]), Lab(m), r.n("n", 0), r.n("videos", 0), _dci(r),
                                                     r.n(pcol, 4), r.n("p_holm", 4), r.n("mde", 3) if r.has("mde") else NA("not computed", "mde")])
    return t


def t12b_model_tests(reg, runs) -> Table:
    spec = [(f"{a} vs llama33_70b", cfg, f"{lab} against Llama 3.3 70B, {cl}") for cfg, cl in CONFIGS for a, lab in ANSWER_MODELS[1:]]
    note = (r"Paired differences on the cases both arms have a value for (model minus Llama 3.3 70B), same configuration. Interval: bootstrap resampling whole videos; $p$: video-level sign-flip test for the three scores, exact McNemar for the two refusal rates (cases as units); "
            r"Holm over the three models within a configuration and metric; MDE: smallest difference detectable at 80\% power from the spread of per-video differences. Bold: Holm $p<0.05$ and the interval excludes 0. Source: models answers \texttt{answer\_contrasts.csv}.")
    return _contrast_table(reg, runs, "T12B", "Answer models against Llama 3.3 70B: paired tests by video.", note, spec, "model")


def t12c_sufficiency(reg, runs) -> Table:
    spec = [(f"{a}: no_sufficiency_check vs full", "no_sufficiency_check vs full", lab.split(" (")[0]) for a, lab in ANSWER_MODELS]
    note = (r"Effect of switching the sufficiency check off within each answer model (no sufficiency check minus full), on the cases both configurations have a value for. Tests as in Table~\ref{tab:t12b}; Holm over the four models within a metric. "
            r"Source: models answers \texttt{answer\_contrasts.csv}.")
    return _contrast_table(reg, runs, "T12C", "The sufficiency check within each answer model: paired tests by video.", note, spec, "sufficiency")


# ------------------------------------------------------------------------------------------------------------------------------ T12D
DEV_ROWS = [  # (contrast id, label, verdict written here after the audit, reading)
    ("a3", "Muse against the contemporaneous local run (32 rows)", "invalid as a model comparison"),
    ("b1", "Llama 4 Scout against local, answer and sufficiency (32 rows)", "development history only"),
    ("b2", "Llama 4 Scout against local, answer only (31 rows)", "development history only"),
    ("b3", "Llama 4 Scout against local, wide check (134 rows)", "development history only"),
    ("d1", "json\\_schema run A against run B, same configuration (31 rows)", "valid as a noise illustration only"),
    ("e1c", "chapters: Llama 3.3 70B against Scout (47 rows)", "development history only"),
    ("e2c", "chapters: gpt-oss-120b against Scout (47 rows)", "development history only"),
    ("e3r", "ranges: gpt-oss-120b against Llama 3.3 70B (48 rows)", "development history only"),
]


def t12d_development(reg, runs) -> Table:
    run = runs["models_audit"]
    con = run.csv("audit_contrasts.csv")
    cols = ["Development comparison", "Videos", "Difference in factual score [95\\% CI]", "Sign-flip $p$", "Holm $p$", "Verdict of the audit"]
    note = (r"The model comparisons made during development (November 2026), recomputed from their saved per-row files with the video-level bootstrap and sign-flip test of this paper. Factual score is the development judge's (claude-haiku-5-5, not Judge v2.4); "
            r"the rows are the 24 development and 8 held-out questions of the diverse benchmark (or its 134-row and 48-row sets), on which the answer, sufficiency and verifier prompts were tuned for the local model; every arm ran at a different time and on a different build. "
            r"Holm is applied within each comparison over its strata (all rows, detail, chapter, timestamp, opening) for a to d, and over the three pairwise model contrasts for e. Source: models audit \texttt{audit\_contrasts.csv}.")
    t = Table("T12D", "Development model comparisons, recomputed.", cols, "lccccl", reg, note, wide=True)
    for cid, label, verdict in DEV_ROWS:
        r = con.one(contrast=cid, subset="all", metric="factual")
        t.add_row(cid, [Lab(label, raw=True), r.n("videos", 0), CI(r.n("diff", 3), r.n("lo", 2), r.n("hi", 2), False, 3, 2), r.n("p_flip", 3), r.n("p_holm", 3), Lab(verdict)])
    return t


# ------------------------------------------------------------------------------------------------------------------------------ T13
def t13_retrieval_models(reg, runs) -> Table:
    run = runs["models_retrieval"]
    arms = run.csv("arms.csv")
    cols = ["Ranking", "MRR [95\\% CI]", "R@5 [95\\% CI]", "Top-1 IoU [95\\% CI]"]
    first = arms.one(ranking="dense_bge_m3", scope="reel", metric="MRR")
    n = use(reg, "T13.n", first.n("n", 0), 0)
    v = use(reg, "T13.videos", first.n("videos", 0), 0)
    note = (rf"The retrieval-ablation protocol (run b) with the model changed: {n} questions on {v} videos; a hit is a chunk of the gold reel overlapping the gold interval by at least min(5 s, 30\% of its length). Side indexes on the same 4,625 chunks of the 315 indexed reels "
            r"(the chunk text production embeds, read read-only from the live index); dense ranking only (the keyword branch never fired on these questions, Table~\ref{tab:t1}). Rerankers re-order the top 12 of the BGE-M3 dense list, as in production. "
            r"The BGE-M3 side index reproduces the saved production dense ranking (same top-1 in all compared lists). Intervals resample whole videos. Models ran on this laptop's CPU in the Hugging Face text-embeddings-inference server. Source: models retrieval \texttt{arms.csv}.")
    t = Table("T13", "Embedding and reranker models: retrieval quality by scope.", cols, "lccc", reg, note, wide=False)
    for scope in ("reel", "mixed4", "whole"):
        t.span(SCOPE_LABEL[scope])
        for rk, label in RANK_LABEL:
            cells = [Lab(label)]
            for m in ("MRR", "R@5", "IoU"):
                r = arms.one(ranking=rk, scope=scope, metric=m)
                cells.append(_ci(r, "mean", "lo", "hi"))
            t.add_row(f"{scope}.{rk}", cells)
    return t


def t13b_tests(reg, runs) -> Table:
    run = runs["models_retrieval"]
    con = run.csv("contrasts.csv")
    cols = ["Scope", "Contrast", "Metric", "Difference [95\\% CI]", "Sign-flip $p$", "Holm $p$", "MDE"]
    note = (r"Paired differences over the same questions (first ranking minus second), bootstrap resampling whole videos; $p$ from the video-level sign-flip test; Holm over the contrasts and metrics of one group (embedding or reranker) within a scope. "
            r"MDE: smallest difference detectable at 80\% power from the spread of per-video differences. Bold: Holm $p<0.05$ and the interval excludes 0. Source: models retrieval \texttt{contrasts.csv}.")
    t = Table("T13B", "Embedding and reranker models: paired tests by video.", cols, "lllcccc", reg, note, wide=True)
    for scope in ("reel", "mixed4", "whole"):
        t.span(SCOPE_LABEL[scope])
        for r in con.where(scope=scope):
            t.add_row(f"{scope}.{r.raw('contrast')}.{r.raw('metric')}", [Lab(scope), Lab(r.raw("contrast")), Lab(r.raw("metric")), _dci(r), r.n("p_flip", 4), r.n("p_holm", 4), r.n("mde", 3)])
    return t


def t13c_cost(reg, runs) -> Table:
    run = runs["models_retrieval"]
    m = run.csv("models.csv")
    cols = ["Model", "Role", "Index size (MB)", "Dimensions", "Indexing speed (chunks/s)", "Request p50 (ms)", "p95 (ms)"]
    note = (r"Size of the vectors of the 4,625-chunk side index (float32, no compression), indexing speed on four CPU cores of the laptop, and the latency of one request on an otherwise idle machine after five warm-up requests: one query for an embedding model, "
            r"one query with 12 passages for a reranker. The laptop is not the production host (an arm64 homelab), so only the ratios between models carry over. Source: models retrieval \texttt{models.csv}.")
    t = Table("T13C", "Embedding and reranker models: index size, speed and request latency.", cols, "llccccc", reg, note, wide=True)
    for name, label in (("bge_m3", "BGE-M3"), ("e5_large", "multilingual-e5-large"), ("mmarco", "mMARCO MiniLM-L12"), ("bge_reranker", "bge-reranker-v2-m3")):
        r = m.one(name=name)
        emb = r.raw("kind") == "embedding"
        t.add_row(name, [Lab(label), Lab(r.raw("kind")), r.n("index_mb", 1) if emb else NA("none", "index_mb"), r.n("dimensions", 0) if emb else NA("none", "dimensions"),
                         r.n("chunks_per_second", 2) if emb else NA("none", "chunks_per_second"), r.n("p50_ms", 0), r.n("p95_ms", 0)])
    return t
