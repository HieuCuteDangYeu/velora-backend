# streaming-latency: what evidence size costs the local answer model

Live measurement of the answer model production uses (`gemma4:e2b-it-qat` on the laptop's Ollama host) called **directly**,
so no homelab, gateway, Langfuse or production config is involved. The request mirrors
`apps/ai-service/src/infrastructure/adapters/ollama-text.client.ts`: streamed, `think: false`, temperature 0.1, no `num_ctx`
(the loaded 4,096-token window is kept; another size would reload the model and disturb live traffic). Output is capped at 160 tokens.

Context is real reference-caption text of **dev** videos only (the first English `detail` question of each of 9 dev videos in
`rag-diverse-v1.jsonl`), centred on the gold interval and cut to 150 / 400 / 800 / 1,500 / 2,200 words, two repetitions per cell.
Videos whose captions are shorter than a budget do not run that cell (16 of 90 cells), so the larger budgets cover fewer videos
(6 of 9 at 1,500 and 2,200 words). Tokens are what the model reports (`prompt_eval_count`, includes the system prompt).
TTFT is wall-clock from sending the request to the first streamed content chunk.

```sh
node eval/streaming-latency/run.cjs            # cold: a unique request id per run and item defeats the prompt cache
node eval/streaming-latency/run.cjs --warm     # each prompt sent once unrecorded, then measured: the repeat-send case
node eval/lib/check-run.cjs eval/results/streaming-latency/<timestamp>
```

Results: `eval/results/streaming-latency/20261207T044841Z/` (cold) and `eval/results/streaming-latency-warm/20261207T044945Z/` (warm).
Both complete, 74 of 74 planned requests, manifest from a clean tree (commit `cb5bd1fc`).

## Results (95% intervals are a bootstrap over videos)

| Context (median prompt tokens) | n / videos | Cold TTFT mean [CI], median, p95 | Cold prefill tok/s | Warm TTFT mean [CI] | Decode tok/s (cold) |
|---|---|---|---|---|---|
| 269 | 18 / 9 | 156 ms [142, 172], 149, 240 | 2,192 | 51 ms [48, 54] | 83.5 |
| 538 | 16 / 8 | 411 ms [244, 723], 260, 2,700 | 2,347 | 32 ms [29, 36] | 83.7 |
| 981 | 16 / 8 | 423 ms [406, 445], 412, 490 | 2,614 | 56 ms [49, 63] | 82.1 |
| 1,745 | 12 / 6 | 715 ms [676, 765], 686, 827 | 2,722 | 68 ms [61, 74] | 80.7 |
| 2,523 | 12 / 6 | 1,044 ms [986, 1,115], 996, 1,210 | 2,730 | 102 ms [94, 111] | 79.8 |

- Cold TTFT grows roughly linearly with evidence size: about 0.15 s at 270 tokens, 1.0 s at 2,500 tokens. Prefill runs at about
  2.2 to 2.7k tokens/s, and decode at about 80 to 84 tokens/s regardless of context, close to the 81 tok/s noted earlier.
- When the host has just seen the identical prompt, TTFT falls to 30 to 100 ms (about 10 times faster at 2,500 tokens). The
  warm "prefill tok/s" values are cache-inflated and not a speed; ignore them.
- The mean in the 538-token cell is inflated by one request (video `kW4OWlprgyk`, repetition 2): its prefill took 2,658 ms for
  522 tokens, where such a prompt normally takes about 0.2 s. The cause is not known from the data. Without it that cell's mean is 258 ms.
  It is kept in the table and `summary.json`; the median (260 ms) is the better summary there.

## Caveats

- This is the model host alone, not the full pipeline: no retrieval, rerank, guardrails, verifier or network hop. Production TTFT
  also includes those stages and the queue (admission control).
- Cold means a different prompt every time. A real chat that re-sends the same evidence prefix may get the warm numbers; whether
  production's prompts keep a stable prefix across turns was not checked here.
- Prompts are an excerpt plus a question, not production's draft prompt (instructions, JSON schema, citations), and the output is
  short (median 20 to 50 tokens), so total latency in production will be higher.
- The host serves live traffic (`NUM_PARALLEL=1`); a concurrent production request would add queueing. None was logged during the runs, but
  that was not monitored. The 2.7 s outlier may be such interference or a throttling event.
- 6 to 9 videos per cell, 2 repetitions. Intervals describe video-to-video spread, not run-to-run noise at a fixed prompt.
- A first rerun of this experiment reused request ids from an earlier run and got warm numbers (TTFT 61 to 115 ms) that I had
  assumed were cold. That run was discarded and the id now includes the run directory; the warm condition above is the deliberate version of it.
