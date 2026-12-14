#!/usr/bin/env python3
"""Proxy for step 1 of Goal 2b when Langfuse is not reachable: the planner queries recorded in the saved v8 development replay traces
(.benchmarks/rag-remediation-v8-20261027-01, both cohorts) and the fixture chunks of the same cases, written as TSV for keyword_hits.sql.
Not the live index and not the rag-diverse questions: the chunk text is `evidenceText` only.

  python3 prep_v8_queries.py OUT_DIR
  docker run -d --rm --name pgkw -e POSTGRES_PASSWORD=x postgres:16-alpine
  docker cp OUT_DIR/chunks.tsv pgkw:/chunks.tsv; docker cp OUT_DIR/queries.tsv pgkw:/queries.tsv; docker cp keyword_hits.sql pgkw:/run.sql
  docker exec pgkw psql -U postgres -v ON_ERROR_STOP=1 -f /run.sql
"""
import json
import os
import sys

D = '.benchmarks/rag-remediation-v8-20261027-01/'
out = sys.argv[1].rstrip('/') + '/'
os.makedirs(out, exist_ok=True)
dev = {r['id'] for r in json.load(open(D + 'dataset-v8-frame-reviewed-20261027-01/development.json'))}
fx = json.load(open(D + 'dataset-v8-frame-reviewed-20261027-01/development-fixtures.json'))
esc = lambda s: str(s).replace('\\', '\\\\').replace('\t', ' ').replace('\n', ' ').replace('\r', ' ')
seen, nq, no_plan = set(), 0, 0
with open(out + 'chunks.tsv', 'w') as chunks, open(out + 'queries.tsv', 'w') as qs:
    for cohort in ['cohort-v8-candidate', 'cohort-v8-baseline']:
        for line in open(D + 'evaluation-70af8622-final-20261029-01/' + cohort + '/responses.jsonl'):
            r = json.loads(line)
            if r['caseId'] not in dev:
                continue
            cid = r['caseId']
            if cid not in seen:
                seen.add(cid)
                for c in fx[cid]['chunks']:
                    chunks.write(f"{esc(cid)}\t{esc(c['id'])}\t{esc(c.get('evidenceText') or '')}\n")
            plan = r['trace']['workflowMetrics']['diagnostics'].get('retrievalPlanActual')
            if not plan:
                no_plan += 1
                continue
            for i, q in enumerate(plan.get('queries') or ([plan['query']] if plan.get('query') else [])):
                qs.write(f"{esc(cid)}\t{cohort}\t{i}\t{esc(plan.get('mode'))}\t{esc(q)}\n")
                nq += 1
print(len(seen), 'cases,', nq, 'queries,', no_plan, 'responses without a retrieval plan')
