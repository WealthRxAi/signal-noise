#!/usr/bin/env node
// Uptime check for the team's live sites, run by .github/workflows/uptime.yml.
//
// A site passes when it answers HTTP 200 with a non-empty body (redirects are
// followed) and, if the entry has `contains`, the body holds that text. An entry
// with `expectStatus` (e.g. 405) passes on exactly that status instead. The
// `contains` check is skipped after `containsUntil` (for time-limited copy such
// as an offer that ends). A failure is retried once before it counts.
//
// Output, for whoever reads the run (Reliability reads it with `gh api`):
//   - one `::error` annotation per site that is down, one `::notice` summary
//   - ops/uptime/results.json (uploaded as the run's artifact)
//   - a table in the run's job summary
// Exit code 1 when any site is down, so the run itself turns red.
//
// No secrets, no dependencies: Node 20+ fetch only.

import { readFile, writeFile, appendFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const UA = 'WealthRxAi-uptime/1.0 (+https://github.com/WealthRxAi/signal-noise/tree/main/ops/uptime)'

export function judge(entry, { status, body, error }, now = new Date()) {
  if (error) return { ok: false, reason: error }
  const expected = entry.expectStatus ?? 200
  if (status !== expected) return { ok: false, reason: expected === 200 ? `HTTP ${status}` : `HTTP ${status}, expected ${expected}` }
  // A non-200 expectation (e.g. 405 from a POST-only endpoint) proves a build is live;
  // its body is whatever the server sends, so only the status is checked.
  if (expected !== 200) return { ok: true, reason: `HTTP ${status} as expected` }
  if (!body || body.trim().length === 0) return { ok: false, reason: 'empty body' }
  const checkText = entry.contains && (!entry.containsUntil || now.getTime() < Date.parse(entry.containsUntil))
  if (checkText && !body.includes(entry.contains)) return { ok: false, reason: `missing text "${entry.contains}"` }
  return { ok: true, reason: checkText ? 'HTTP 200, text found' : 'HTTP 200' }
}

export async function probe(url, { timeoutMs = 20000, fetchImpl = fetch } = {}) {
  const started = Date.now()
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': UA, accept: 'text/html,*/*' },
    })
    const body = await res.text()
    return { status: res.status, body, ms: Date.now() - started, finalUrl: res.url || url }
  } catch (e) {
    const msg = e?.name === 'TimeoutError' ? `timeout after ${timeoutMs} ms` : (e?.cause?.code || e?.message || String(e))
    return { error: msg, ms: Date.now() - started, finalUrl: url }
  }
}

export async function checkAll(entries, { retryDelayMs = 10000, now = () => new Date(), ...opts } = {}) {
  return Promise.all(
    entries.map(async (entry) => {
      let r = await probe(entry.url, opts)
      let verdict = judge(entry, r, now())
      let attempts = 1
      if (!verdict.ok) {
        await new Promise((s) => setTimeout(s, retryDelayMs))
        r = await probe(entry.url, opts)
        verdict = judge(entry, r, now())
        attempts = 2
      }
      return {
        name: entry.name,
        url: entry.url,
        ok: verdict.ok,
        reason: verdict.reason,
        status: r.status ?? null,
        bytes: r.body ? Buffer.byteLength(r.body) : 0,
        ms: r.ms,
        final_url: r.finalUrl,
        attempts,
      }
    })
  )
}

function oneLine(s) {
  return String(s).replace(/[\r\n%]/g, ' ')
}

async function main() {
  const entries = JSON.parse(await readFile(path.join(HERE, 'urls.json'), 'utf8'))
  const results = await checkAll(entries)
  const down = results.filter((r) => !r.ok)
  const report = {
    checked_at: new Date().toISOString(),
    total: results.length,
    up: results.length - down.length,
    down: down.map((r) => r.name),
    results,
  }
  await writeFile(path.join(HERE, 'results.json'), JSON.stringify(report, null, 2) + '\n')

  for (const r of results) {
    console.log(`${r.ok ? 'UP  ' : 'DOWN'} ${r.name.padEnd(18)} ${String(r.status ?? '-').padEnd(4)} ${String(r.ms).padStart(6)} ms  ${r.url}  ${r.reason}`)
    if (!r.ok) console.log(`::error title=DOWN ${oneLine(r.name)}::${oneLine(`${r.url} — ${r.reason} (after ${r.attempts} tries)`)}`)
  }
  console.log(`::notice title=Uptime ${report.up}/${report.total} up::${oneLine(down.length ? `down: ${report.down.join(', ')}` : 'all sites up')}`)

  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = results.map((r) => `| ${r.ok ? '✅' : '❌'} | ${r.name} | ${r.status ?? '-'} | ${r.ms} ms | ${r.reason} | ${r.url} |`)
    const md = [`### Uptime ${report.up}/${report.total} up · ${report.checked_at}`, '', '| | Site | Status | Time | Result | URL |', '|---|---|---|---|---|---|', ...rows, ''].join('\n')
    await appendFile(process.env.GITHUB_STEP_SUMMARY, md)
  }
  process.exitCode = down.length ? 1 : 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e)
    process.exitCode = 2
  })
}
