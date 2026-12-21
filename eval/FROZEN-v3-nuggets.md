# Frozen experiment configuration

Written by `node eval/freeze.cjs`. After this freeze, prompts are not edited. Verify with `node eval/freeze.cjs --check`.

- Git tag: `paper-freeze-v3-nuggets-20261221`
- Commit: `5da64cc73b83c62cde89ce92037c4745a5c543ea` (branch `paper/dataset-v2`)
- Date (UTC): 20261221

## Judge
| Item | Value |
|---|---|
| `Judge v2 version` | `judge-v2.4  (eval/judge_v2/settings.json)` |
| `Judge v2 model` | `claude-haiku-4-5-20251001  (eval/judge_v2/settings.json)` |
| `heldout-v3 nugget content hash` | `7896feb4e33b948227da3e8d5655c135  (eval/nuggets/heldout-v3.reviewed.sha256.json)` |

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
| `eval/nuggets/heldout-v3.json` | `f5f4d1c54141897937a242d8e072e15ce068bc9fe55a64f095769714b8a495b6` |
| `eval/nuggets/heldout-v3.reviewed.sha256.json` | `d87432d1cc4e08ce82f1cb6856c9bf6ea5ef75b9193717dbe8b2cad5ff6cdd31` |
| `.benchmarks/dataset-v2/t3-sets.json` | `627340d0aaba0a4e42875c55da77025a93756105415adcb60a5e4f8ed6444e35` |

<!-- freeze-data:begin -->
```json
{
  "tag": "paper-freeze-v3-nuggets-20261221",
  "date": "20261221",
  "commit": "5da64cc73b83c62cde89ce92037c4745a5c543ea",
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
    "Judge v2 version": {
      "value": "judge-v2.4",
      "source": "eval/judge_v2/settings.json"
    },
    "Judge v2 model": {
      "value": "claude-haiku-4-5-20251001",
      "source": "eval/judge_v2/settings.json"
    },
    "heldout-v3 nugget content hash": {
      "value": "7896feb4e33b948227da3e8d5655c135",
      "source": "eval/nuggets/heldout-v3.reviewed.sha256.json"
    }
  },
  "datasets": {
    "eval/nuggets/heldout-v3.json": "f5f4d1c54141897937a242d8e072e15ce068bc9fe55a64f095769714b8a495b6",
    "eval/nuggets/heldout-v3.reviewed.sha256.json": "d87432d1cc4e08ce82f1cb6856c9bf6ea5ef75b9193717dbe8b2cad5ff6cdd31",
    ".benchmarks/dataset-v2/t3-sets.json": "627340d0aaba0a4e42875c55da77025a93756105415adcb60a5e4f8ed6444e35"
  }
}
```
<!-- freeze-data:end -->
