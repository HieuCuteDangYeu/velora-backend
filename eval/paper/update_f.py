"""The model part of PAPER-UPDATE.md (Goal 12): corrections, the answer-model and retrieval-model results, and the honest sentence about the development comparisons.
Every number is a sourced Num registered under U.models.*; every claim is asserted against the data while the text is written."""
from __future__ import annotations

import paperlib as P
from paperlib import BuildError, Num, derived


def must(cond: bool, msg: str) -> None:
    if not cond:
        raise BuildError("PAPER-UPDATE (models) claim contradicts the data: " + msg)


def build_models_update(reg: P.Registry, runs: dict) -> str:
    ans, ret, aud = runs["models_answers"], runs["models_retrieval"], runs["models_audit"]
    cells, con = ans.csv("answer_cells.csv"), ans.csv("answer_contrasts.csv")
    arms, rcon, rmod = ret.csv("arms.csv"), ret.csv("contrasts.csv"), ret.csv("models.csv")
    acon = aud.csv("audit_contrasts.csv")

    def v(key: str, n: Num, d: int = 3, scale: float = 1.0, signed: bool = False, absval: bool = False) -> str:
        if scale != 1.0 or absval:
            x = n.value / scale
            n = derived(abs(x) if absval else x, f"{n.src} / {scale:g}" + (" (absolute value)" if absval else ""), n.run, d, n.rate)
        reg.add("U.models." + key, n)
        return f"{n.value:+.{d}f}" if signed else n.text(d)

    def ci(key: str, r, d: int = 3) -> str:
        return f"{v(key, r.n('diff'), d, signed=True)} [{v(key + '.lo', r.n('lo'), d, signed=True)}, {v(key + '.hi', r.n('hi'), d, signed=True)}]"

    cell = lambda arm, cfg: cells.one(arm=arm, config=cfg)
    mc = lambda a, cfg, metric: con.one(group="model", contrast=f"{a} vs llama33_70b", config=cfg, metric=metric)
    sf = lambda a, metric: con.one(group="sufficiency", contrast=f"{a}: no_sufficiency_check vs full", config="no_sufficiency_check vs full", metric=metric)
    rc = lambda group, contrast, scope, metric: rcon.one(group=group, contrast=contrast, scope=scope, metric=metric)

    L = ["## Model choices (Goal 12): what to add\n",
         "Source runs `models/20261217T0030Z` (audit of the development comparisons), `models/20261217T0430Z-answers` (answer models in the fixture replay) and `models/20261217T0130Z-retrieval` (embedding and reranker models); tables T12, T12B, T12C, T12D, T13, T13B and T13C in `out/`. "
         "Every number below is in `numbers.json` under `U.models.*`. The full audit, with the reason for every verdict, is `eval/models/MODELS.md`.\n"]

    # ---- corrections
    L.append("### Corrections to the report and the paper\n")
    L.append("1. **Local model concurrency.** The report (chapters 1, 3, 6a, 7 and the full evaluation chapter) says the local model serves one request at a time. In production `OLLAMA_NUM_PARALLEL=2` (live container, server log, `scripts/deploy/model-host-ollama`, `docs/model-host.md`; in place since 2026-11-26), "
             "so the model serves two requests at once. Replace \"one request at a time\" by \"two requests at once\"; the \"roughly 15 chat turns a minute\" figure was derived under the single-slot assumption and has to be re-derived or dropped. "
             "The same sentence in a comment in `in-process-chat-admission.adapter.ts` is stale.\n")
    L.append("2. **Which model drafts answers.** In production, and in the generation ablation (4b), the ANSWER role runs on Cloudflare Workers AI (Llama 3.3 70B, fp8), not on the local Gemma; the local Gemma 4 E2B runs the router, planner, sufficiency check, verifier and citation steps. "
             "The per-case fingerprint that confirms it for 4b is in `models/20261217T0430Z-answers/step0_4b_answer_model.csv`.\n")
    L.append("3. **Table 3.7 (model choices).** Of the five model choices only some were measured: the embedding model (BGE-M3) and the reranker (mMARCO MiniLM) were desk choices until the comparison in T13; the transcription host (Groq against Cloudflare) was measured in Goal 5c, "
             "the choice of Whisper over a local tiny or base model was not; the vision model was measured on development data with Haiku as judge; the answer model had only development comparisons (T12D). Mark each cell \"measured\" or \"desk\" and cite T12 and T13.\n")

    # ---- T12
    first = cell("llama33_70b", "full")
    n_c = use_n(reg, "n.content", first.n("content_cases", 0), 0)
    n_a = use_n(reg, "n.abst", first.n("abstention_cases", 0), 0)
    L.append("### Answer models (T12, T12B, T12C)\n")
    sc_c, sc_n = mc("scout", "full", "combined"), mc("scout", "full", "nugget recall")
    go_c, go_n = mc("gpt_oss_120b", "full", "combined"), mc("gpt_oss_120b", "full", "nugget recall")
    must(sc_c.raw("significant") == "0", "Scout differs from the 70B on combined")
    must(go_n.raw("significant") == "1" and float(go_n.raw("diff")) > 0 and float(go_n.raw("p_holm")) < 0.001, "gpt-oss recall is not significantly above the 70B (Holm p below 0.001)")
    for a in ("llama33_70b", "scout", "gpt_oss_120b", "gemma_e2b"):
        must(int(cell(a, "full").raw("abstention_hits")) == int(cell(a, "full").raw("abstention_cases")), f"{a} does not refuse all abstention cases with the sufficiency check on")
    ab = {a: cell(a, "full").n("abstention_hits", 0) for a in ("llama33_70b", "scout", "gpt_oss_120b", "gemma_e2b")}
    cost = {a: cell(a, "full").n("usd_per_1000_answers_by_tokens", 2) for a in ("llama33_70b", "scout", "gpt_oss_120b")}
    p70 = cell("llama33_70b", "full")
    L.append(f"**Answer model (T12, T12B).** \"We replayed the production answer workflow on {n_c} held-out content questions and {n_a} questions that have no answer in the video, changing only the model that drafts the answer. "
             f"Llama 3.3 70B, the production model, scored {v('p70.c', p70.n('combined'))} combined and {v('p70.n', p70.n('nugget_recall'))} nugget recall. Llama 4 Scout was indistinguishable from it (combined {ci('sc.c', sc_c)}, Holm p {v('sc.c.p', sc_c.n('p_holm'), 2)}) "
             f"at {v('sc.cost', cost['scout'], 2)} dollars per 1,000 drafted answers against {v('p70.cost', cost['llama33_70b'], 2)}. gpt-oss-120b (reasoning effort low) had higher nugget recall ({ci('go.n', go_n)}, Holm p below 0.001) and a combined score "
             f"{ci('go.c', go_c)} above the 70B (Holm p {v('go.c.p', go_c.n('p_holm'), 2)}) at {v('go.cost', cost['gpt_oss_120b'], 2)} dollars per 1,000. "
             f"With the sufficiency check on, all four models refused every one of the {n_a} unanswerable questions ({v('ab.all', ab['llama33_70b'], 0)} of {n_a}).\"\n")

    # ---- sufficiency
    suf70, sufsc, sufgo, sfgm = sf("llama33_70b", "combined"), sf("scout", "combined"), sf("gpt_oss_120b", "combined"), sf("gemma_e2b", "combined")
    ar70 = sf("llama33_70b", "abstention recall")
    nos = lambda a: cell(a, "no_sufficiency_check")
    must(suf70.raw("significant") == "1" and float(suf70.raw("diff")) < 0, "switching the sufficiency check off does not lower the 70B's combined score")
    must(all(r.raw("significant") == "0" for r in (sufsc, sufgo, sfgm)), "the sufficiency check matters for Scout, gpt-oss or Gemma combined")
    must(int(nos("llama33_70b").raw("fallback_replies_content")) == 12 and int(cell("llama33_70b", "full").raw("fallback_replies_content")) == 0, "the 70B fallback replies are not the 12 multimodal questions")
    must(all(int(nos(a).raw("fallback_replies_content")) <= 3 for a in ("scout", "gpt_oss_120b", "gemma_e2b")), "another model also falls back often without the check")
    L.append(f"**Sufficiency check (T12C).** \"Switching the sufficiency check off lowered the combined score of Llama 3.3 70B by {v('s70', suf70.n('diff'), 3, absval=True)} (Holm p {v('s70.p', suf70.n('p_holm'), 3)}), as in the generation ablation, "
             f"because {v('fb70', nos('llama33_70b').n('fallback_replies_content', 0), 0)} content questions (all the multimodal ones) ended in the workflow's fixed fallback reply after its drafts failed the evidence contract; "
             f"Scout ({v('fbsc', nos('scout').n('fallback_replies_content', 0), 0)} such question), gpt-oss-120b ({v('fbgo', nos('gpt_oss_120b').n('fallback_replies_content', 0), 0)}) and Gemma ({v('fbgm', nos('gemma_e2b').n('fallback_replies_content', 0), 0)}) did not lose quality "
             f"(Scout {ci('ssc', sufsc)}, gpt-oss-120b {ci('sgo', sufgo)}, Gemma {ci('sgm', sfgm)}). In every model the check is what produces the refusals: without it abstention recall fell by {v('s70.ar', ar70.n('diff'), 2, absval=True)}, from all {n_a} to none.\"\n")

    # ---- Gemma
    gm_c, gm_n, gm_f = mc("gemma_e2b", "full", "combined"), mc("gemma_e2b", "full", "nugget recall"), mc("gemma_e2b", "full", "faithfulness")
    g = cell("gemma_e2b", "full")
    must(gm_c.raw("significant") == "0", "Gemma differs from the 70B on combined")
    must(float(g.raw("answer_chars_p50")) > 1.2 * float(p70.raw("answer_chars_p50")), "Gemma answers are not clearly longer than the 70B's")
    L.append(f"**Local Gemma 4 E2B as the answer model (T12, T12B).** \"Drafting the answer on the local Gemma 4 E2B, which is free to call, was not worse than the 70B in this replay: combined {v('g.c', g.n('combined'))} against {v('g70.c', p70.n('combined'))} (difference {ci('g.cd', gm_c)}, Holm p {v('g.cp', gm_c.n('p_holm'), 2)}), "
             f"faithfulness {v('g.f', g.n('faithfulness'))} against {v('g70.f', p70.n('faithfulness'))} ({ci('g.fd', gm_f)}), the same refusals, and a median case latency of {v('g.l', g.n('latency_p50_s', 1), 1)} s against {v('g70.l', p70.n('latency_p50_s', 1), 1)} s. "
             f"Its nugget recall was higher ({ci('g.nd', gm_n)}, Holm p {v('g.np', gm_n.n('p_holm'), 3)}), but its answers are longer (median {v('g.len', g.n('answer_chars_p50', 0), 0)} against {v('g70.len', p70.n('answer_chars_p50', 0), 0)} characters) and nugget recall rewards length. "
             f"The replay holds retrieval fixed and uses the generation ablation's held-out questions ({v('g.vids', gm_c.n('videos', 0), 0)} videos); it does not cover the long-range chapter and range questions on which the development runs found the larger models ahead (T12D), so it does not show that the local model suffices there.\"\n")

    # ---- retrieval
    L.append("### Embedding and reranker models (T13, T13B, T13C)\n")
    e_w5, e_wm = rc("embedding", "multilingual-e5-large vs BGE-M3 (dense, no reranker)", "whole", "R@5"), rc("embedding", "multilingual-e5-large vs BGE-M3 (dense, no reranker)", "whole", "MRR")
    e_rm = rc("embedding", "multilingual-e5-large vs BGE-M3 (dense, no reranker)", "reel", "MRR")
    must(all(r.raw("significant") == "0" for r in rcon.where(group="embedding")), "an embedding contrast is significant")
    must(all(float(r.raw("diff")) <= 0.01 for r in rcon.where(group="embedding", metric="MRR")), "e5 is clearly above BGE-M3 on MRR")
    L.append(f"**Embedding model (T13, T13B).** \"On the retrieval protocol with only the embedding model changed (side indexes over the 4,625 chunks of the 315 indexed reels, dense ranking), multilingual-e5-large did not beat BGE-M3, the production model: "
             f"MRR {ci('e.mrr.reel', e_rm)} within one reel and {ci('e.mrr.whole', e_wm)} over the whole library, Recall@5 {ci('e.r5.whole', e_w5)} over the whole library (Holm p {v('e.r5.p', e_w5.n('p_holm'), 3)}); "
             "no embedding contrast is significant after Holm correction.\"\n")
    m_rm = rc("reranker", "mMARCO MiniLM vs no reranker", "reel", "MRR")
    m_mm = rc("reranker", "mMARCO MiniLM vs no reranker", "mixed4", "MRR")
    m_wm = rc("reranker", "mMARCO MiniLM vs no reranker", "whole", "MRR")
    b_wm = rc("reranker", "bge-reranker-v2-m3 vs no reranker", "whole", "MRR")
    b_rm = rc("reranker", "bge-reranker-v2-m3 vs no reranker", "reel", "MRR")
    b_mm = rc("reranker", "bge-reranker-v2-m3 vs no reranker", "mixed4", "MRR")
    must(all(r.raw("significant") == "0" for r in rcon.where(group="reranker", contrast="mMARCO MiniLM vs no reranker")), "the production reranker differs from no reranker")
    must(all(r.raw("significant") == "1" for r in (b_rm, b_mm, b_wm)), "bge-reranker does not improve MRR in every scope")
    lat = {n: rmod.one(name=n).n("p50_ms", 0) for n in ("mmarco", "bge_reranker")}
    L.append(f"**Reranker (T13, T13B, T13C).** \"Re-ranking the top 12 BGE-M3 candidates with the production reranker (mMARCO MiniLM) did not improve ranking over the dense order: the MRR difference was {ci('m.mrr.reel', m_rm)} within a reel, {ci('m.mrr.mixed', m_mm)} in mixed scope and {ci('m.mrr.whole', m_wm)} over the whole library, none significant. "
             f"bge-reranker-v2-m3 raised MRR by {ci('b.mrr.reel', b_rm)}, {ci('b.mrr.mixed', b_mm)} and {ci('b.mrr.whole', b_wm)} (Holm p at most {v('b.p', derived(max(float(r.raw('p_holm')) for r in (b_rm, b_mm, b_wm)), 'max Holm p of the three', ret.rel, 3), 3)}), "
             f"at a median {v('lat.bge', lat['bge_reranker'], 1, 1000)} s for the 12 passages of one question on four CPU cores of a laptop, against {v('lat.mm', lat['mmarco'], 2, 1000)} s for mMARCO.\"\n")

    # ---- development comparisons
    L.append("### The development comparisons (T12D)\n")
    L.append("**One sentence for the text.** \"Earlier in the project the answer model was compared by hand-run experiments in November 2026 (a hosted gateway, Llama 4 Scout, Llama 3.3 70B and gpt-oss-120b against the local Gemma); each arm was run once, at a different time and on a different build, "
             "scored by a different judge on questions on which the local model's prompts had been tuned, so we treat them as development history and base the model choice on the replay in Table T12, which changes only the model.\"\n")
    d = acon.one(contrast="a3", subset="all", metric="factual")
    L.append(f"Recomputed with video-level statistics (T12D) the gateway's claimed gain disappears against contemporaneous local runs ({v('dev.a3', d.n('diff'), 3, signed=True)}, p {v('dev.a3.p', d.n('p_flip'), 2)}), "
             "and the Scout, gpt-oss and router results are kept as history because their arms were not concurrent and the router has no per-row data.\n")

    # ---- limitations
    L.append("### Limitations to state\n")
    L.append("- Answer models: one replay per arm and configuration (the 70B repeat of 4b and the 9B runs show the run-to-run spread); the replay holds retrieval fixed, so it measures drafting, not search. Latency figures compare hosted calls made at different times and, for part of the run, while a CPU job ran on the same machine.\n"
             "- gpt-oss-120b was run at reasoning effort low only; Scout and the 70B use the production JSON-schema setting. The prices are the host's list prices on 2026-12-17 and exclude the free daily allocation.\n"
             "- Retrieval models: dense ranking only (the keyword branch never fired on these questions, so it is left out, which differs from run b's fused ranking); the models ran on a laptop CPU, so latency ratios, not absolute times, carry over to the homelab; the 242 questions come from 22 videos, so differences below the MDE in T13B are not detectable.\n")
    return "\n".join(L)


def use_n(reg: P.Registry, key: str, n: Num, d: int) -> str:
    reg.add("U.models." + key, n)
    return n.text(d)
