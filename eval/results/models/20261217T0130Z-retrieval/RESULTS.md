# Retrieval models: results (generated from the saved rankings)

## Scope: reel

| ranking | MRR | R@5 | IoU |
|---|---|---|---|
| dense_bge_m3 | 0.656 [0.600, 0.709] | 0.798 [0.743, 0.852] | 0.236 [0.192, 0.285] |
| dense_bge_m3__bge_reranker | 0.746 [0.690, 0.802] | 0.839 [0.776, 0.897] | 0.314 [0.260, 0.375] |
| dense_bge_m3__mmarco | 0.678 [0.621, 0.733] | 0.785 [0.722, 0.851] | 0.266 [0.218, 0.314] |
| dense_e5_large | 0.638 [0.586, 0.687] | 0.752 [0.695, 0.812] | 0.244 [0.208, 0.285] |

## Scope: mixed4

| ranking | MRR | R@5 | IoU |
|---|---|---|---|
| dense_bge_m3 | 0.604 [0.544, 0.662] | 0.736 [0.677, 0.794] | 0.223 [0.180, 0.272] |
| dense_bge_m3__bge_reranker | 0.694 [0.642, 0.740] | 0.748 [0.688, 0.803] | 0.294 [0.249, 0.344] |
| dense_bge_m3__mmarco | 0.614 [0.547, 0.672] | 0.719 [0.655, 0.779] | 0.245 [0.197, 0.296] |
| dense_e5_large | 0.575 [0.514, 0.633] | 0.678 [0.604, 0.748] | 0.229 [0.192, 0.273] |

## Scope: whole

| ranking | MRR | R@5 | IoU |
|---|---|---|---|
| dense_bge_m3 | 0.490 [0.432, 0.554] | 0.657 [0.586, 0.721] | 0.174 [0.130, 0.232] |
| dense_bge_m3__bge_reranker | 0.585 [0.532, 0.639] | 0.674 [0.601, 0.734] | 0.237 [0.198, 0.285] |
| dense_bge_m3__mmarco | 0.489 [0.425, 0.555] | 0.620 [0.550, 0.681] | 0.184 [0.144, 0.235] |
| dense_e5_large | 0.455 [0.383, 0.532] | 0.583 [0.491, 0.670] | 0.174 [0.135, 0.219] |

## Paired contrasts (a minus b; video-level bootstrap interval; sign-flip p; Holm within group and scope)

| group | scope | contrast | metric | diff | 95% CI | p | Holm p | MDE | sig |
|---|---|---|---|---|---|---|---|---|---|
| embedding | reel | multilingual-e5-large vs BGE-M3 (dense, no reranker) | MRR | -0.018 | [-0.064, +0.026] | 0.462 | 0.924 | 0.072 | no |
| embedding | reel | multilingual-e5-large vs BGE-M3 (dense, no reranker) | R@5 | -0.045 | [-0.093, +0.000] | 0.121 | 0.363 | 0.082 | no |
| embedding | reel | multilingual-e5-large vs BGE-M3 (dense, no reranker) | IoU | +0.008 | [-0.029, +0.041] | 0.672 | 0.924 | 0.069 | no |
| embedding | mixed4 | multilingual-e5-large vs BGE-M3 (dense, no reranker) | MRR | -0.029 | [-0.069, +0.010] | 0.180 | 0.360 | 0.074 | no |
| embedding | mixed4 | multilingual-e5-large vs BGE-M3 (dense, no reranker) | R@5 | -0.058 | [-0.107, -0.006] | 0.077 | 0.231 | 0.089 | no |
| embedding | mixed4 | multilingual-e5-large vs BGE-M3 (dense, no reranker) | IoU | +0.006 | [-0.030, +0.037] | 0.725 | 0.725 | 0.068 | no |
| embedding | whole | multilingual-e5-large vs BGE-M3 (dense, no reranker) | MRR | -0.036 | [-0.083, +0.010] | 0.171 | 0.342 | 0.076 | no |
| embedding | whole | multilingual-e5-large vs BGE-M3 (dense, no reranker) | R@5 | -0.074 | [-0.128, -0.025] | 0.023 | 0.070 | 0.064 | no |
| embedding | whole | multilingual-e5-large vs BGE-M3 (dense, no reranker) | IoU | +0.001 | [-0.035, +0.038] | 0.966 | 0.966 | 0.078 | no |
| reranker | reel | mMARCO MiniLM vs no reranker | MRR | +0.022 | [-0.010, +0.053] | 0.203 | 0.407 | 0.051 | no |
| reranker | reel | mMARCO MiniLM vs no reranker | R@5 | -0.012 | [-0.046, +0.022] | 0.656 | 0.656 | 0.056 | no |
| reranker | reel | mMARCO MiniLM vs no reranker | IoU | +0.030 | [+0.003, +0.058] | 0.052 | 0.157 | 0.060 | no |
| reranker | mixed4 | mMARCO MiniLM vs no reranker | MRR | +0.010 | [-0.023, +0.043] | 0.528 | 1.000 | 0.054 | no |
| reranker | mixed4 | mMARCO MiniLM vs no reranker | R@5 | -0.017 | [-0.053, +0.018] | 0.492 | 1.000 | 0.064 | no |
| reranker | mixed4 | mMARCO MiniLM vs no reranker | IoU | +0.022 | [-0.003, +0.047] | 0.108 | 0.433 | 0.055 | no |
| reranker | whole | mMARCO MiniLM vs no reranker | MRR | -0.002 | [-0.038, +0.028] | 0.916 | 0.916 | 0.068 | no |
| reranker | whole | mMARCO MiniLM vs no reranker | R@5 | -0.037 | [-0.075, -0.004] | 0.117 | 0.469 | 0.045 | no |
| reranker | whole | mMARCO MiniLM vs no reranker | IoU | +0.011 | [-0.018, +0.038] | 0.449 | 0.898 | 0.059 | no |
| reranker | reel | bge-reranker-v2-m3 vs no reranker | MRR | +0.090 | [+0.062, +0.118] | 0.000 | 0.002 | 0.049 | yes |
| reranker | reel | bge-reranker-v2-m3 vs no reranker | R@5 | +0.041 | [+0.012, +0.071] | 0.039 | 0.156 | 0.052 | no |
| reranker | reel | bge-reranker-v2-m3 vs no reranker | IoU | +0.078 | [+0.048, +0.107] | 0.000 | 0.003 | 0.049 | yes |
| reranker | mixed4 | bge-reranker-v2-m3 vs no reranker | MRR | +0.090 | [+0.060, +0.119] | 0.000 | 0.002 | 0.051 | yes |
| reranker | mixed4 | bge-reranker-v2-m3 vs no reranker | R@5 | +0.012 | [-0.005, +0.035] | 0.500 | 1.000 | 0.028 | no |
| reranker | mixed4 | bge-reranker-v2-m3 vs no reranker | IoU | +0.071 | [+0.042, +0.095] | 0.001 | 0.005 | 0.057 | yes |
| reranker | whole | bge-reranker-v2-m3 vs no reranker | MRR | +0.095 | [+0.067, +0.123] | 0.000 | 0.001 | 0.054 | yes |
| reranker | whole | bge-reranker-v2-m3 vs no reranker | R@5 | +0.017 | [+0.004, +0.032] | 0.125 | 0.469 | 0.020 | no |
| reranker | whole | bge-reranker-v2-m3 vs no reranker | IoU | +0.064 | [+0.037, +0.092] | 0.001 | 0.005 | 0.066 | yes |
| reranker | reel | bge-reranker-v2-m3 vs mMARCO MiniLM | MRR | +0.068 | [+0.040, +0.096] | 0.001 | 0.005 | 0.048 | yes |
| reranker | reel | bge-reranker-v2-m3 vs mMARCO MiniLM | R@5 | +0.054 | [+0.019, +0.092] | 0.023 | 0.117 | 0.063 | no |
| reranker | reel | bge-reranker-v2-m3 vs mMARCO MiniLM | IoU | +0.048 | [+0.016, +0.080] | 0.007 | 0.041 | 0.066 | yes |
| reranker | mixed4 | bge-reranker-v2-m3 vs mMARCO MiniLM | MRR | +0.080 | [+0.049, +0.112] | 0.000 | 0.002 | 0.052 | yes |
| reranker | mixed4 | bge-reranker-v2-m3 vs mMARCO MiniLM | R@5 | +0.029 | [+0.005, +0.056] | 0.062 | 0.312 | 0.056 | no |
| reranker | mixed4 | bge-reranker-v2-m3 vs mMARCO MiniLM | IoU | +0.049 | [+0.022, +0.075] | 0.003 | 0.016 | 0.062 | yes |
| reranker | whole | bge-reranker-v2-m3 vs mMARCO MiniLM | MRR | +0.097 | [+0.059, +0.140] | 0.000 | 0.001 | 0.078 | yes |
| reranker | whole | bge-reranker-v2-m3 vs mMARCO MiniLM | R@5 | +0.054 | [+0.022, +0.095] | 0.008 | 0.039 | 0.046 | yes |
| reranker | whole | bge-reranker-v2-m3 vs mMARCO MiniLM | IoU | +0.053 | [+0.025, +0.083] | 0.002 | 0.013 | 0.067 | yes |

## Query latency (idle machine, one request at a time, after 5 warm-up requests)

| model | kind | per request | p50 ms | p95 ms |
|---|---|---|---|---|
| bge_m3 | embed | one query | 79.9 | 126.9 |
| e5_large | embed | one query | 84.3 | 121.1 |
| bge_reranker | rerank | 12 passages | 7778.6 | 8548.7 |
| mmarco | rerank | 12 passages | 434.9 | 546.9 |
