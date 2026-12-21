"""T14 Goal 13A dataset checks: the owner's spot check of 60 retrieval rows, the answer-case error from the nugget review, and the design counts of the T2 sensitivity analysis."""
from __future__ import annotations

from paperlib import CI, Lab, Table

REASON_LABELS = [("vague", "Question vague"), ("asr", "Caption errors"), ("shifted", "Range in wrong place"), ("short", "Range too short"), ("long", "Range too long"),
                 ("absent", "Answer not in range"), ("other", "Other topic")]


def t14a_spot_check(reg, runs) -> Table:
    run = runs["d2_spot"]
    ret, ans = run.csv("spot_check_retrieval.csv"), run.csv("spot_check_answer_cases.csv")
    cols = ["Check", "Items marked", "Errors", "Error rate [Wilson 95\\% CI]"]
    note = (r"Retrieval: the owner marked 60 retrieval rows drawn at random from the reviewed rows the model reviewer called answered; strict counts only wrong, any counts fixable and wrong. "
            r"Answer cases: the owner reviewed the nuggets of all 174 content cases and flagged those whose question or reference looks wrong (a full review, not a sample). "
            r"Source: dataset-v2 spot-check run, \texttt{spot\_check\_retrieval.csv} and \texttt{spot\_check\_answer\_cases.csv}.")
    t = Table("T14A", "Owner's checks of the new datasets (Goal 13A): error rates.", cols, "lccc", reg, note)
    for scope, label in (("strict (wrong)", "Retrieval rows, strict (wrong)"), ("any (fixable + wrong)", "Retrieval rows, any problem (fixable + wrong)")):
        r = ret.one(scope=scope)
        t.add_row(scope[:6], [Lab(label), r.n("marked", 0), r.n("errors", 0), r.ci("rate", "wilson_lo", "wilson_hi")])
    a = ans.rows[0]
    r = ans.one(scope=a["scope"])
    t.add_row("answer", [Lab("Answer cases flagged in the full nugget review"), r.n("reviewed", 0), r.n("flagged", 0), r.ci("rate", "wilson_lo", "wilson_hi")])
    return t


def t14b_strata(reg, runs) -> Table:
    run = runs["d2_spot"]
    st = run.csv("spot_check_strata.csv")
    cols = ["Group", "Rows", "Correct", "Fixable", "Wrong"] + [lab for _, lab in REASON_LABELS]
    note = (r"The 60 marked retrieval rows by question type and by reference tier, with the number of times each reason was ticked for a fixable or wrong row (a row can carry more than one reason). "
            r"The groups are small: read them as a description of where the 9 problem rows are, not as a comparison. Source: dataset-v2 spot-check run, \texttt{spot\_check\_strata.csv}.")
    t = Table("T14B", "Spot check of retrieval rows by question type and reference tier, with the reasons ticked.", cols, "l" + "c" * (len(cols) - 1), reg, note, wide=True)
    for dim in ("question type", "reference tier"):
        t.span(dim)
        for d in [x for x in st.rows if x["dimension"] == dim]:
            r = st.one(dimension=dim, value=d["value"])
            t.add_row(d["value"], [Lab(d["value"]), r.n("marked", 0), r.n("correct", 0), r.n("fixable", 0), r.n("wrong", 0)] + [r.n(f"reason_{k}", 0) for k, _ in REASON_LABELS])
    return t


def t14c_sensitivity(reg, runs) -> Table:
    run = runs["d2_spot"]
    des = run.csv("t2_sensitivity_design.csv")
    cols = ["Analysis", "Videos", "Answered rows", "Videos with rows", "Videos with 5+ rows", "MDE paired MRR", "Status"]
    note = (r"Pre-specified before any Goal 13B run: the same T2 analysis without the whole question type where the owner's spot-check failures cluster (detail: all 6 fixable rows and 2 of the 3 wrong rows). "
            r"Answered rows: reviewed rows with the verdict answered. MDE: \texttt{mde\_clusters} with the between-video SD of 0.1144 and k equal to the videos with 5 or more answered rows; the design needs 44 videos for an MDE of 0.05 or less. "
            r"Below 44 videos the analysis is descriptive only and makes no MDE claim (the MDE is printed only to show how far the design is from the target). Source: dataset-v2 spot-check run, \texttt{t2\_sensitivity\_design.csv}.")
    t = Table("T14C", "T2 sensitivity analysis without the question type where the spot-check failures cluster: design counts.", cols, "llccccl", reg, note, wide=True)
    for d in des.rows:
        r = des.one(analysis=d["analysis"])
        mde = r.n("mde_paired_mrr", 3) if r.has("mde_paired_mrr") else r.na("not computed", "mde_paired_mrr")
        status = Lab("MDE claim allowed") if d["status"].startswith("MDE claim") else Lab("descriptive only")
        t.add_row(d["analysis"][:12], [Lab(d["analysis"]), Lab(d["population"]), r.n("answered_rows", 0), r.n("videos_with_rows", 0), r.n("videos_with_5_or_more_rows", 0), mde, status])
    return t
