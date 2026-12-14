CREATE TABLE chunks (case_id text, chunk_id text, txt text, sv tsvector);
CREATE TABLE queries (case_id text, cohort text, qi int, mode text, q text);
\copy chunks (case_id, chunk_id, txt) FROM '/chunks.tsv'
\copy queries FROM '/queries.tsv'
UPDATE chunks SET sv = to_tsvector('simple', txt);
CREATE TEMP TABLE r AS
SELECT q.*, 
  (SELECT count(*) FROM chunks c WHERE c.case_id=q.case_id AND c.sv @@ websearch_to_tsquery('simple', q.q)) AS all_hits,
  (SELECT count(*) FROM chunks c WHERE c.case_id=q.case_id AND c.sv @@ (SELECT to_tsquery('simple', string_agg(quote_literal(w.lexeme),' | ')) FROM unnest(to_tsvector('simple', q.q)) w)) AS any_hits,
  (SELECT count(*) FROM chunks c WHERE c.case_id=q.case_id) AS n_chunks,
  array_length(regexp_split_to_array(trim(q.q), '\s+'),1) AS n_words
FROM queries q;
\echo == per mode (all query strings)
SELECT mode, count(*) n, count(*) FILTER (WHERE all_hits>0) all_ge1, count(*) FILTER (WHERE any_hits>0) any_ge1, round(avg(n_words),1) mean_words, round(avg(all_hits),2) mean_all, round(avg(any_hits::numeric/n_chunks),3) any_frac_of_chunks FROM r GROUP BY mode ORDER BY mode;
\echo == hybrid, unique (case,query) over both cohorts
SELECT count(*) n, count(*) FILTER (WHERE all_hits>0) all_ge1, count(*) FILTER (WHERE any_hits>0) any_ge1 FROM (SELECT DISTINCT ON (case_id,q) * FROM r WHERE mode='REEL_HYBRID') x;
\echo == hybrid by word count bucket
SELECT CASE WHEN n_words<=3 THEN '1-3' WHEN n_words<=6 THEN '4-6' WHEN n_words<=10 THEN '7-10' ELSE '11+' END b, count(*) n, count(*) FILTER (WHERE all_hits>0) all_ge1 FROM r WHERE mode='REEL_HYBRID' GROUP BY 1 ORDER BY 1;
\echo == sample of hybrid queries that DID match all-words
SELECT left(q,110) q, all_hits FROM r WHERE mode='REEL_HYBRID' AND all_hits>0 LIMIT 8;
\echo == sample of hybrid queries that did not
SELECT left(q,110) q FROM r WHERE mode='REEL_HYBRID' AND all_hits=0 LIMIT 6;
