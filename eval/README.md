# Paper experiments: shared harness

Provider-free building blocks for the streaming / advanced-RAG paper. Existing benchmark runners and datasets stay in
`eval/rag/` and `scripts/ops/`; new experiments import `eval/lib/` so every run meets the same rules.

| Rule | Where it is enforced |
|---|---|
| Outputs under `eval/results/<goal>/<timestamp>/` | `openRun({ goal })` |
| `manifest.json` (git commit + dirty flag, flags, models, prompt hashes, dataset sha256, start/end, status) written before the first item and finished after the last | `openRun`, `run.finish` |
| Resumable per item; failures are logged to `errors.jsonl` and retried, never cached | `run.runItems` |
| Resuming with a different flag, model, prompt or dataset is refused | `openRun({ resumeDir })` |
| A run with missing items is `partial`, never `complete` | `run.finish(expectedIds)` |
| Held-out rows are not selectable without `allowHeldout`; one video may not sit in both splits | `eval/lib/splits.cjs` |

## Use

```js
const h = require('./eval/lib/run-harness.cjs');
const { selectSplit, assertVideoLevelSplit } = require('./eval/lib/splits.cjs');

const file = 'eval/rag/datasets/rag-diverse-v1.jsonl';
const rows = require('node:fs').readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
assertVideoLevelSplit(rows);
const dev = selectSplit(rows, 'dev'); // heldout throws unless { allowHeldout: true } (final run only)

const run = h.openRun({
  goal: 'my-experiment',
  resumeDir: process.env.RESUME_DIR,            // omit for a new run
  flags: { rerank: true },                      // every switch the run depends on
  models: { answer: 'gemma4:e2b-it-qat' },      // ids/versions actually used, read from the live service
  prompts: h.hashFiles(['apps/ai-service/src/infrastructure/adapters/chat-prompt-builder.adapter.ts']),
  dataset: h.describeDataset(file, { version: 'rag-diverse-v1' }),
});
await run.runItems(dev, async (row) => ({ /* one item's result */ }));
console.log(run.finish(dev.map((r) => r.id)));  // complete | partial | failed
```

Check a finished run: `node eval/lib/check-run.cjs eval/results/<goal>/<timestamp>`

Tests: `node --test eval/lib/`
