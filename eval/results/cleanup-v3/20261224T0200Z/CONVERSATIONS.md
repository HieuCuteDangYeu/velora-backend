# Deletion log: the "UX 13B" test conversations (2026-12-24)

The T4 run created one conversation per question (150, in `ux-v3/20261223T1812Z/results.jsonl`) between the bot and the test account. They were deleted at the owner's request.

What was found (read-only first): 165 conversations named `UX 13B nnnn`, all created by the test account with the bot as the only other member: the 150 of the run and 15 earlier probe conversations of the same name (2026-12-21 to 2026-12-23, from client tests). 300 + 4 member rows, 522 + 20 messages.

What was deleted:
- Mongo `conversation_db` (through the conversation service's own client and router, `eval/stats-13b/ux13b_delete_conversations.js`): 165 conversations, 304 conversation members, 542 messages (filters: conversation ids, and the name prefix on the conversation delete). Afterwards no conversation named `UX 13B ...` is left.
- AI-service database (Aiven), table `ConversationMemory`: 150 rows keyed by those conversation ids (a summary of each test chat), deleted in one transaction; the table went from 8,301 to 8,151 rows.
- Not needed: `ReelShare` rows (0 left; they went with the deleted reels).

Not touched: the test account's `UserMemory` facts, Redis caches (they expire), the Langfuse Cloud traces of the run (30-day retention; the run keeps its own export), the stage export and results of the run (no question or answer text).
