// Static checks on the SQL migrations: no database needed.
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "supabase", "migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const sql = Object.fromEntries(files.map((f) => [f, readFileSync(join(dir, f), "utf8")]));
const strip = (s) => s.replace(/--.*$/gm, "");
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("  ok  " + name); };

console.log("migrations");

t("every view created in a migration is security_invoker", () => {
  for (const [f, s] of Object.entries(sql)) {
    for (const m of strip(s).matchAll(/create\s+(?:or\s+replace\s+)?view\s+([\w.]+)([^;]*?)\sas\s/gi)) {
      assert.match(m[2], /security_invoker\s*=\s*(true|on)/i, `${f}: view ${m[1]} lacks security_invoker`);
    }
  }
});

const m3 = files.find((f) => f.startsWith("0003_"));
t("0003 exists", () => assert.ok(m3, "0003 migration missing"));
const s3 = strip(sql[m3]);

t("0003 sets board_health to security_invoker", () => {
  assert.match(s3, /alter view public\.board_health set \(security_invoker = true\)/);
});

t("0003 revokes every write privilege on board_health from anon and authenticated, keeps SELECT", () => {
  const rev = s3.match(/revoke ([^']+?)\s+on public\.board_health from anon, authenticated/);
  assert.ok(rev, "no revoke on board_health");
  for (const p of ["insert", "update", "delete", "truncate", "references", "trigger"]) assert.ok(rev[1].includes(p), "missing " + p);
  assert.ok(!/select/.test(rev[1]), "must not revoke select");
  assert.match(s3, /grant select on public\.board_health to anon, authenticated/);
});

t("0003 pins search_path on all four lint-0011 functions", () => {
  for (const f of [
    "ai_news_touch_last_seen()",
    "sig_words(text)",
    "find_semantic_merges(double precision, interval)",
    "apply_semantic_merges(double precision, interval)",
  ]) {
    const esc = f.replace(/[()]/g, "\\$&");
    assert.match(s3, new RegExp(`alter function public\\.${esc} set search_path = public, pg_temp`), f);
    assert.match(s3, new RegExp(`to_regprocedure\\('public\\.${esc}'\\)`), f + " guard");
  }
});

t("0003 is guarded and idempotent (no create/drop of objects, no data changes)", () => {
  assert.match(s3, /to_regclass\('public\.board_health'\) is not null/);
  assert.ok(!/\b(drop|insert into|update public|delete from|truncate table)\b/i.test(s3.replace(/revoke[^']*/g, "")), "unexpected DDL/DML");
});

t("no migration touches the calibrated constants", () => {
  for (const [f, s] of Object.entries(sql)) {
    for (const c of ["CONFIRMED_AT", "MATCH_THRESHOLD", "MIN_CORPUS_FOR_IDF", "FETCH_WAVE"]) {
      assert.ok(!strip(s).includes(c), `${f} mentions ${c}`);
    }
  }
});

console.log(`  ${n} migration checks passed`);
