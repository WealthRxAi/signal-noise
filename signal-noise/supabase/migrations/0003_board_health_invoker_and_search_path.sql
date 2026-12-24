-- 0003: close two Supabase security-advisor findings on igussyvvpcrgriugnvlx.
--
--   ERROR lint 0010 security_definer_view   public.board_health
--   WARN  lint 0011 function_search_path_mutable
--         public.ai_news_touch_last_seen, public.sig_words,
--         public.find_semantic_merges, public.apply_semantic_merges
--
-- Idempotent: every statement can run again with the same result, and each
-- object is skipped if it does not exist (board_health was created on the
-- live database, not by 0001/0002).
--
-- Why security_invoker is safe for board_health: the view reads
-- public.signal_stories, public.ai_news and public.feed_health. Both tables
-- have RLS with a "public read" SELECT policy (using true) and anon holds
-- SELECT on them; feed_health is already security_invoker. Checked read-only
-- on 2026-12-24 by running the view's queries as role anon: the same counts
-- as the current definer view (stories_24h 1559, live_sources 42,
-- null_clusters 0). So the public site and the watchdogs see the same numbers.
--
-- Why search_path = public, pg_temp (and not ''): the vector extension lives
-- in schema public, and find_semantic_merges uses its <=> operator
-- unqualified. Pinning to public keeps that working while removing the
-- caller-controlled search_path that lint 0011 flags; pg_temp last stops a
-- temporary object from shadowing anything.
--
-- No calibrated constants are touched (CONFIRMED_AT, MATCH_THRESHOLD,
-- MIN_CORPUS_FOR_IDF, FETCH_WAVE live in the edge function, not here).

do $$
begin
  if to_regclass('public.board_health') is not null then
    -- Run the view with the querying role's permissions and RLS.
    execute 'alter view public.board_health set (security_invoker = true)';
    -- The view is read-only health stats: nobody outside the owner needs
    -- to write through it. Keep SELECT for anon/authenticated.
    execute 'revoke insert, update, delete, truncate, references, trigger
               on public.board_health from anon, authenticated';
    execute 'grant select on public.board_health to anon, authenticated';
  end if;

  if to_regprocedure('public.ai_news_touch_last_seen()') is not null then
    execute 'alter function public.ai_news_touch_last_seen() set search_path = public, pg_temp';
  end if;

  if to_regprocedure('public.sig_words(text)') is not null then
    execute 'alter function public.sig_words(text) set search_path = public, pg_temp';
  end if;

  if to_regprocedure('public.find_semantic_merges(double precision, interval)') is not null then
    execute 'alter function public.find_semantic_merges(double precision, interval) set search_path = public, pg_temp';
  end if;

  if to_regprocedure('public.apply_semantic_merges(double precision, interval)') is not null then
    execute 'alter function public.apply_semantic_merges(double precision, interval) set search_path = public, pg_temp';
  end if;
end
$$;

-- Verify after applying (read-only):
--   select reloptions from pg_class where oid = 'public.board_health'::regclass;
--     -> {security_invoker=true}
--   select privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'board_health' and grantee = 'anon';
--     -> SELECT only
--   select proname, proconfig from pg_proc
--    where proname in ('ai_news_touch_last_seen','sig_words','find_semantic_merges','apply_semantic_merges');
--     -> {"search_path=public, pg_temp"} on all four
--   select health_verdict, stories_24h, live_sources from public.board_health;  -- as before
--
-- Roll back (if ever needed):
--   alter view public.board_health reset (security_invoker);
--   alter function public.sig_words(text) reset search_path;  -- and the other three
