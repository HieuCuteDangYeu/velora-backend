# Deletion log, Goal 13B step 6 (2026-12-24, about 02:50 +07)

After the last Goal 13B run (`ux-v3/20261223T1812Z`), the 60 `[paper-test]` reels of the Goal 13A ingestion run (30 short, 30 long) were deleted from production with `eval/streaming/cleanup.cjs --apply` (`cleanup.json`: per reel the API delete, the `index.delete_reel` message, the uploaded source object and the media folder in storage, and the verification).

- Dry run before: 60 title matches, 60 owned by the test user, 60 recorded by the ingestion run, 0 not ours.
- Result: 60 of 60 API deletes returned 200; `allClean: true`, 0 errors; per reel: 0 Reel rows, 0 indexing rows, 0 documents, 0 live projections, 0 open tasks, HLS master playlist 404.
- Dry run after: 0 `[paper-test]` reels left.
- Side indexes (retrieval side indexer on the homelab, TEI containers on the laptop, `~/tei-side-index-v3`) were removed earlier, after the retrieval and model runs.
- Not deleted: the 150 conversations the UX run created with the bot account (one per question, `UX 13B nnnn`), which now share deleted reels; and the Langfuse Cloud project data of the run (30-day retention).
