# Deviations from eval/dataset-v2/PREREG.md

PREREG.md is not edited after selection starts. Every departure, interpretation or event that the pre-registration did not foresee is listed here with its date, the reason and what had
been seen at the time.

| date (UTC+7) | what | why | what had been seen |
|---|---|---|---|
| 2026-12-18 | One feasibility search before the plan was committed: `yt-dlp --flat-playlist ytsearch3:"creative commons attribution lecture"` (3 results). | To learn whether yt-dlp works from this machine. | The first result was `kW4OWlprgyk`, which is already in rag-diverse-sources-v1 (so it is excluded by the novelty rule anyway). No candidate was looked at or kept. |
| 2026-12-18 | `select.cjs` searches with YouTube's duration filter (under 4 min for short cells; 4 to 20 min and over 20 min for long cells) next to the Creative Commons filter. PREREG 5.1 names only the Creative Commons filter. | A plain Creative Commons search returns mostly videos outside the 20 to 180 s and 300 to 1,800 s bands; the duration filter reaches the bands. It only widens the pool toward the required bands; the length rule (5.3) is still applied to every result. | Nothing about candidates. |
| 2026-12-18 | The English share is exactly 0.50 in the plan (30 of 60), which satisfies "no language above 50%". | Plan arithmetic. | Nothing about candidates. |
