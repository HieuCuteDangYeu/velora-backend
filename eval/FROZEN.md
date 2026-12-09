# Frozen experiment configuration

Written by `node eval/freeze.cjs`. After this freeze, prompts are not edited. Verify with `node eval/freeze.cjs --check`.

- Git tag: `paper-freeze-20261209`
- Commit: `82f3096bb1a101bdd645047eb4f8d9c0704b5191` (branch `paper/judge-v2`)
- Date (UTC): 20261209

## Judge
| Item | Value |
|---|---|
| `judge model (answer benchmark and diverse e2e)` | `claude-haiku-5-5  (scripts/ops/run-claude-rag-judge.cjs)` |
| `evaluator contract version` | `velora-rag-evaluation-v10  (scripts/ops/rag-evaluation-contract.cjs)` |
| `Judge v2 version` | `judge-v2.4  (eval/judge_v2/settings.json)` |
| `Judge v2 model` | `claude-haiku-4-5-20251001  (eval/judge_v2/settings.json)` |
| `Judge v2 nugget content hash (present only after the nugget freeze)` | `92be746d127dcefdb5c26dc5efd2d117  (eval/nuggets/dev-100.json)` |

## Prompt files (sha256)
| File | sha256 |
|---|---|
| `apps/ai-service/src/application/use-cases/build-grounded-answer-revision.use-case.ts` | `1d046bc647fb7016e39e9a54b303e6a193b731d21346b4d8d6a0f5ca231b8ce6` |
| `apps/ai-service/src/application/use-cases/check-context-sufficiency.use-case.ts` | `8ea22d2590f8c1200cf211bf074c381a0f1d82b097cf51c786095b87c332f46f` |
| `apps/ai-service/src/application/use-cases/classify-rag-input.use-case.ts` | `46e93d28247b6f3e085d539921ea4f2ab7f146a349a207d4f06b68e5f611902a` |
| `apps/ai-service/src/application/use-cases/context-tool-agent.use-case.ts` | `eb44821ae903e4df3acc3ee05dfb5dd048637df8341feda0e15d78e7967f497f` |
| `apps/ai-service/src/application/use-cases/generate-draft-answer.use-case.ts` | `8629114328aec917ff0612e546c81cf6e1b3f6230ab0de76180fe37cf304df0c` |
| `apps/ai-service/src/application/use-cases/query-router-agent.use-case.ts` | `814058b3053c8b479f95ed53b026ab76b2f409e0fb69dd110a20bb9d950109e9` |
| `apps/ai-service/src/application/use-cases/rewrite-retrieval-query.use-case.ts` | `d1b8e7cdfafe76afcd1f42076e8e98c44f72f2ab3c2f184bd1ae9caddfe12ad8` |
| `apps/ai-service/src/application/use-cases/stream-final-answer.use-case.ts` | `9520b430efef7bbac8580023f7c4f11e020acea21cbe6df5be9eabc563dfe17a` |
| `apps/ai-service/src/application/use-cases/verifier-agent.use-case.ts` | `bc6f0a98ecf132b6fec2e185274557480f9e18c37b19e81570c6e5d788f84175` |
| `apps/ai-service/src/domain/services/rag-guardrail/rag-output-guardrail.ts` | `d20eb03035fe4b8024a844a2cf0db1ae9d40cf34a13ff614eb55e12379013347` |
| `apps/ai-service/src/infrastructure/adapters/chat-prompt-builder.adapter.ts` | `5b06571c83abb1b345e1f76e160b70a4731c8532f50060260977df60154e2689` |
| `apps/ai-service/src/infrastructure/adapters/deterministic-retrieval-engine.adapter.ts` | `9c78627da6167ed152b4c73977d5771ce536496578cc4d782cacb0a56ffbbbfa` |
| `apps/ai-service/src/infrastructure/adapters/llm/conversation-summary.prompt.ts` | `eafa7222c235947a562aaed5652af58c122c8f411529b4a0136cf3dfc4440ad5` |
| `apps/ai-service/src/infrastructure/adapters/remote-evidence-answer-check.adapter.ts` | `01f3f7744660f309f6a307ab21f5294e648203fee87f9ba4e9da9305c77f83c9` |
| `apps/ai-service/src/infrastructure/adapters/structured-llm-citation-attribution.adapter.ts` | `f4d2879d7cbf571cc1188c0eeab6b1609c19a1c246cce7284c42dcc977371537` |
| `eval/judge_v2/prompts/v1/nugget_judge.txt` | `d565ead45f813b5ddb963ce6e1c04f71ea5d36764838b11161e0d12ec19b83fb` |
| `eval/judge_v2/prompts/v1/nuggets_extract.txt` | `0c3820dd89f158a9b6f6447b68f4d061ec93b3beeca1a4a17632d2bfbdd4256e` |
| `eval/judge_v2/prompts/v1/pairwise.txt` | `0a9cc1044eeb1a38363727b88174ffb038b4f6b635a7037c9ac317ddd3f1b004` |
| `eval/judge_v2/prompts/v3/claims.txt` | `3dc687221a9128f6e3e43d333642f108f7aa9c95cdd502f50a8ec1f4d28a73bb` |
| `eval/judge_v2/settings.json` | `4df6e21b8e89a739186512ccd65d0748a57911e14c754e95632fcc5f32dbc82a` |

## Datasets (sha256)
| File | sha256 |
|---|---|
| `eval/rag/datasets/rag-chat-answers-v1.jsonl` | `d439f5dab8f9645ce89c0f1d2b2808edd7b4267640c45f86c07a753e27a1761b` |
| `eval/rag/datasets/rag-conversation-recall-v1.jsonl` | `b2c405825e7b164557bbd08333f6553286f5780acd1c924759d8308e95e2a029` |
| `eval/rag/datasets/rag-diverse-sources-v1.json` | `bd3ca052388a0a52a8c47c684d264fe6b443767c273179cd7e62058f1ab83d94` |
| `eval/rag/datasets/rag-diverse-sources-v2-lang.json` | `8b507668da59382995e8ec3ca2b8f87a9556fb485cb0722773cb0b917e34a62d` |
| `eval/rag/datasets/rag-diverse-v1.jsonl` | `cda961ccbd3f0fe8f3989d640eaf1e5661b50c07698c1f08253bb9dc0bbf5d3a` |
| `eval/rag/datasets/rag-diverse-visual-v1.jsonl` | `45567be8147c0bb42251a4b8433aee3d27b6e29fa57d62ecf1a0bb2fbef8c822` |
| `eval/rag/datasets/rag-generalization-v1.jsonl` | `a802a570ab3e1aa238854acb0efcb230ca95a03a6231a5eed9385011808f6bed` |
| `eval/rag/datasets/rag-guardrail-classifier-v1.jsonl` | `8d4c8726c6fec804cc3469310109c2c257cbfd38c52a086c9eeb425bfb409bc6` |
| `eval/rag/datasets/rag-guardrail-v1.jsonl` | `f98568b7bc9c97416e653ea4bbcba009084599119dbb854d2a2901356627ba2e` |
| `eval/rag/datasets/rag-photo-v1.jsonl` | `32674a35c8cbfd83fa21acb41953d5fbf6f380f3d374264ed3cbca707683dc98` |
| `eval/rag/datasets/rag-reranker-generalization-v1.json` | `00824aacef3ace6c8384e99bb6a90a73c46bf69ad83c74e098223c347ac0682f` |
| `eval/rag/datasets/rag-router-no-shared-reel-v1.jsonl` | `e497c2433b58f1304110774102d3720d0db39daf6d41f087fe3a5696b752106a` |
| `eval/rag/datasets/rag-router-scope-v1.jsonl` | `604db2fa1e86ff8554e9e8d454db10ed4a11c739817e088932ce4b20c5be87c8` |
| `eval/rag/datasets/rag-scraped-v1-provisional.jsonl` | `784c91fb843f936335ec1cf42508236e22f26c5056327fd957e76c102b605021` |
| `eval/rag/datasets/rag-semantic-live-v1-crosslingual.jsonl` | `c3109fe8b438fe091102ca17f573aaf7cad2061a554138b33f25e5c87a47f8ef` |
| `eval/rag/datasets/rag-semantic-live-v1-zh.jsonl` | `8c439b4ec4cd1d8b83e83175545447dabd3c394a5aed4a636d3426ad390f8fbc` |
| `eval/rag/datasets/rag-semantic-live-v1.jsonl` | `03cf27ae672dde4c73c7afef0ab72295515f9c5be11a04e12feae9199cd16c93` |
| `eval/nuggets/dev-100.json` | `337fd96807d38813de24be3aa4f91af49b2af73ebfca38cf4039b016ede007dc` |
| `.benchmarks/rag-remediation-v8-20261027-01/dataset-v8-frame-reviewed-20261027-01/development.json` | `71183c92e233ee0f4eb31cc59ca88b6b29c760a872f55801f63778f37d2c8e01` |
| `.benchmarks/rag-remediation-v8-20261027-01/dataset-v8-frame-reviewed-20261027-01/held_out.json` | `0c78e2634b57f8a99d94f90e9d49da6905745d3de9f1d7c519fd2bd65560c03f` |
| `.benchmarks/rag-remediation-v8-20261027-01/dataset-v8-frame-reviewed-20261027-01/manifest.json` | `cd289096328625082671597ba3b2cc57845685c5a8caf8909a703e4f818f2e70` |
| `.benchmarks/rag-remediation-v8-20261027-01/dataset-v8-frame-reviewed-20261027-01/operational.json` | `e12c92f81a04c3d15341bafefb69f247429f829f671ff31647ddab15d3fa17f4` |
| `.benchmarks/diverse-run6-reel.json` | `364f6fca331ae2e404f1d4a4752a95e4c08faed1760dcd0cdd4288b29ce5f80b` |
| `.benchmarks/diverse-run6-whole.json` | `499dd7574a7add075556a1051345b1c99dd27e01ffa3d2133dc512e6a0248438` |

<!-- freeze-data:begin -->
```json
{
  "tag": "paper-freeze-20261209",
  "date": "20261209",
  "commit": "82f3096bb1a101bdd645047eb4f8d9c0704b5191",
  "prompts": {
    "apps/ai-service/src/application/use-cases/build-grounded-answer-revision.use-case.ts": "1d046bc647fb7016e39e9a54b303e6a193b731d21346b4d8d6a0f5ca231b8ce6",
    "apps/ai-service/src/application/use-cases/check-context-sufficiency.use-case.ts": "8ea22d2590f8c1200cf211bf074c381a0f1d82b097cf51c786095b87c332f46f",
    "apps/ai-service/src/application/use-cases/classify-rag-input.use-case.ts": "46e93d28247b6f3e085d539921ea4f2ab7f146a349a207d4f06b68e5f611902a",
    "apps/ai-service/src/application/use-cases/context-tool-agent.use-case.ts": "eb44821ae903e4df3acc3ee05dfb5dd048637df8341feda0e15d78e7967f497f",
    "apps/ai-service/src/application/use-cases/generate-draft-answer.use-case.ts": "8629114328aec917ff0612e546c81cf6e1b3f6230ab0de76180fe37cf304df0c",
    "apps/ai-service/src/application/use-cases/query-router-agent.use-case.ts": "814058b3053c8b479f95ed53b026ab76b2f409e0fb69dd110a20bb9d950109e9",
    "apps/ai-service/src/application/use-cases/rewrite-retrieval-query.use-case.ts": "d1b8e7cdfafe76afcd1f42076e8e98c44f72f2ab3c2f184bd1ae9caddfe12ad8",
    "apps/ai-service/src/application/use-cases/stream-final-answer.use-case.ts": "9520b430efef7bbac8580023f7c4f11e020acea21cbe6df5be9eabc563dfe17a",
    "apps/ai-service/src/application/use-cases/verifier-agent.use-case.ts": "bc6f0a98ecf132b6fec2e185274557480f9e18c37b19e81570c6e5d788f84175",
    "apps/ai-service/src/domain/services/rag-guardrail/rag-output-guardrail.ts": "d20eb03035fe4b8024a844a2cf0db1ae9d40cf34a13ff614eb55e12379013347",
    "apps/ai-service/src/infrastructure/adapters/chat-prompt-builder.adapter.ts": "5b06571c83abb1b345e1f76e160b70a4731c8532f50060260977df60154e2689",
    "apps/ai-service/src/infrastructure/adapters/deterministic-retrieval-engine.adapter.ts": "9c78627da6167ed152b4c73977d5771ce536496578cc4d782cacb0a56ffbbbfa",
    "apps/ai-service/src/infrastructure/adapters/llm/conversation-summary.prompt.ts": "eafa7222c235947a562aaed5652af58c122c8f411529b4a0136cf3dfc4440ad5",
    "apps/ai-service/src/infrastructure/adapters/remote-evidence-answer-check.adapter.ts": "01f3f7744660f309f6a307ab21f5294e648203fee87f9ba4e9da9305c77f83c9",
    "apps/ai-service/src/infrastructure/adapters/structured-llm-citation-attribution.adapter.ts": "f4d2879d7cbf571cc1188c0eeab6b1609c19a1c246cce7284c42dcc977371537",
    "eval/judge_v2/prompts/v1/nugget_judge.txt": "d565ead45f813b5ddb963ce6e1c04f71ea5d36764838b11161e0d12ec19b83fb",
    "eval/judge_v2/prompts/v1/nuggets_extract.txt": "0c3820dd89f158a9b6f6447b68f4d061ec93b3beeca1a4a17632d2bfbdd4256e",
    "eval/judge_v2/prompts/v1/pairwise.txt": "0a9cc1044eeb1a38363727b88174ffb038b4f6b635a7037c9ac317ddd3f1b004",
    "eval/judge_v2/prompts/v3/claims.txt": "3dc687221a9128f6e3e43d333642f108f7aa9c95cdd502f50a8ec1f4d28a73bb",
    "eval/judge_v2/settings.json": "4df6e21b8e89a739186512ccd65d0748a57911e14c754e95632fcc5f32dbc82a"
  },
  "judge": {
    "judge model (answer benchmark and diverse e2e)": {
      "value": "claude-haiku-5-5",
      "source": "scripts/ops/run-claude-rag-judge.cjs"
    },
    "evaluator contract version": {
      "value": "velora-rag-evaluation-v10",
      "source": "scripts/ops/rag-evaluation-contract.cjs"
    },
    "Judge v2 version": {
      "value": "judge-v2.4",
      "source": "eval/judge_v2/settings.json"
    },
    "Judge v2 model": {
      "value": "claude-haiku-4-5-20251001",
      "source": "eval/judge_v2/settings.json"
    },
    "Judge v2 nugget content hash (present only after the nugget freeze)": {
      "value": "92be746d127dcefdb5c26dc5efd2d117",
      "source": "eval/nuggets/dev-100.json"
    }
  },
  "datasets": {
    "eval/rag/datasets/rag-chat-answers-v1.jsonl": "d439f5dab8f9645ce89c0f1d2b2808edd7b4267640c45f86c07a753e27a1761b",
    "eval/rag/datasets/rag-conversation-recall-v1.jsonl": "b2c405825e7b164557bbd08333f6553286f5780acd1c924759d8308e95e2a029",
    "eval/rag/datasets/rag-diverse-sources-v1.json": "bd3ca052388a0a52a8c47c684d264fe6b443767c273179cd7e62058f1ab83d94",
    "eval/rag/datasets/rag-diverse-sources-v2-lang.json": "8b507668da59382995e8ec3ca2b8f87a9556fb485cb0722773cb0b917e34a62d",
    "eval/rag/datasets/rag-diverse-v1.jsonl": "cda961ccbd3f0fe8f3989d640eaf1e5661b50c07698c1f08253bb9dc0bbf5d3a",
    "eval/rag/datasets/rag-diverse-visual-v1.jsonl": "45567be8147c0bb42251a4b8433aee3d27b6e29fa57d62ecf1a0bb2fbef8c822",
    "eval/rag/datasets/rag-generalization-v1.jsonl": "a802a570ab3e1aa238854acb0efcb230ca95a03a6231a5eed9385011808f6bed",
    "eval/rag/datasets/rag-guardrail-classifier-v1.jsonl": "8d4c8726c6fec804cc3469310109c2c257cbfd38c52a086c9eeb425bfb409bc6",
    "eval/rag/datasets/rag-guardrail-v1.jsonl": "f98568b7bc9c97416e653ea4bbcba009084599119dbb854d2a2901356627ba2e",
    "eval/rag/datasets/rag-photo-v1.jsonl": "32674a35c8cbfd83fa21acb41953d5fbf6f380f3d374264ed3cbca707683dc98",
    "eval/rag/datasets/rag-reranker-generalization-v1.json": "00824aacef3ace6c8384e99bb6a90a73c46bf69ad83c74e098223c347ac0682f",
    "eval/rag/datasets/rag-router-no-shared-reel-v1.jsonl": "e497c2433b58f1304110774102d3720d0db39daf6d41f087fe3a5696b752106a",
    "eval/rag/datasets/rag-router-scope-v1.jsonl": "604db2fa1e86ff8554e9e8d454db10ed4a11c739817e088932ce4b20c5be87c8",
    "eval/rag/datasets/rag-scraped-v1-provisional.jsonl": "784c91fb843f936335ec1cf42508236e22f26c5056327fd957e76c102b605021",
    "eval/rag/datasets/rag-semantic-live-v1-crosslingual.jsonl": "c3109fe8b438fe091102ca17f573aaf7cad2061a554138b33f25e5c87a47f8ef",
    "eval/rag/datasets/rag-semantic-live-v1-zh.jsonl": "8c439b4ec4cd1d8b83e83175545447dabd3c394a5aed4a636d3426ad390f8fbc",
    "eval/rag/datasets/rag-semantic-live-v1.jsonl": "03cf27ae672dde4c73c7afef0ab72295515f9c5be11a04e12feae9199cd16c93",
    "eval/nuggets/dev-100.json": "337fd96807d38813de24be3aa4f91af49b2af73ebfca38cf4039b016ede007dc",
    ".benchmarks/rag-remediation-v8-20261027-01/dataset-v8-frame-reviewed-20261027-01/development.json": "71183c92e233ee0f4eb31cc59ca88b6b29c760a872f55801f63778f37d2c8e01",
    ".benchmarks/rag-remediation-v8-20261027-01/dataset-v8-frame-reviewed-20261027-01/held_out.json": "0c78e2634b57f8a99d94f90e9d49da6905745d3de9f1d7c519fd2bd65560c03f",
    ".benchmarks/rag-remediation-v8-20261027-01/dataset-v8-frame-reviewed-20261027-01/manifest.json": "cd289096328625082671597ba3b2cc57845685c5a8caf8909a703e4f818f2e70",
    ".benchmarks/rag-remediation-v8-20261027-01/dataset-v8-frame-reviewed-20261027-01/operational.json": "e12c92f81a04c3d15341bafefb69f247429f829f671ff31647ddab15d3fa17f4",
    ".benchmarks/diverse-run6-reel.json": "364f6fca331ae2e404f1d4a4752a95e4c08faed1760dcd0cdd4288b29ce5f80b",
    ".benchmarks/diverse-run6-whole.json": "499dd7574a7add075556a1051345b1c99dd27e01ffa3d2133dc512e6a0248438"
  }
}
```
<!-- freeze-data:end -->
