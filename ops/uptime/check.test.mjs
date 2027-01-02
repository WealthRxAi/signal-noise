import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { judge, probe, checkAll, summarize, jsonMismatches } from './check.mjs'

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }))
  })
}

test('judge: 200 with a body passes', () => {
  assert.deepEqual(judge({}, { status: 200, body: '<html>hi</html>' }), { ok: true, reason: 'HTTP 200' })
})

test('judge: non-200, empty body and network errors fail', () => {
  assert.equal(judge({}, { status: 503, body: 'x' }).reason, 'HTTP 503')
  assert.equal(judge({}, { status: 200, body: '   \n' }).reason, 'empty body')
  assert.equal(judge({}, { error: 'ENOTFOUND' }).reason, 'ENOTFOUND')
})

test('judge: contains is enforced until containsUntil, then skipped', () => {
  const entry = { contains: '$9.99/month', containsUntil: '2027-01-01T04:59:59Z' }
  const before = new Date('2026-12-21T18:00:00Z')
  const after = new Date('2027-01-02T00:00:00Z')
  assert.equal(judge(entry, { status: 200, body: 'Founder $9.99/month' }, before).ok, true)
  assert.equal(judge(entry, { status: 200, body: 'no offer' }, before).ok, false)
  assert.equal(judge(entry, { status: 200, body: 'no offer' }, after).ok, true)
})

test('judge: expectStatus passes on exactly that status, fails on anything else (200 included)', () => {
  const entry = { expectStatus: 405 }
  assert.deepEqual(judge(entry, { status: 405, body: '' }), { ok: true, reason: 'HTTP 405 as expected' })
  assert.equal(judge(entry, { status: 200, body: '<html>old build</html>' }).reason, 'HTTP 200, expected 405')
  assert.equal(judge(entry, { status: 404, body: 'nope' }).ok, false)
  assert.equal(judge(entry, { error: 'ENOTFOUND' }).ok, false)
})

test('judge: json is enforced key by key until jsonUntil, and names what is wrong', () => {
  const entry = { json: { lockInOpen: true, missing: [] }, jsonUntil: '2027-01-09T12:00:00Z' }
  const before = new Date('2026-12-26T18:00:00Z')
  const after = new Date('2027-01-10T00:00:00Z')
  const open = JSON.stringify({ lockInOpen: true, missing: [], freeLaunch: true, paidFrom: '2027-01-12T05:00:00.000Z' })
  const shut = JSON.stringify({ lockInOpen: false, missing: ['stripe_keys', 'founding_coupon'] })
  assert.deepEqual(judge(entry, { status: 200, body: open }, before), { ok: true, reason: 'HTTP 200, JSON lockInOpen, missing as expected' })
  const bad = judge(entry, { status: 200, body: shut }, before)
  assert.equal(bad.ok, false)
  assert.equal(bad.reason, 'JSON lockInOpen is false, expected true; missing is ["stripe_keys","founding_coupon"], expected []')
  assert.equal(judge(entry, { status: 200, body: '<html>sign in</html>' }, before).reason, 'body is not JSON')
  assert.equal(judge(entry, { status: 503, body: open }, before).reason, 'HTTP 503')
  // after jsonUntil (the lock-in closes 49 h before the paid date) only the 200 is checked
  assert.deepEqual(judge(entry, { status: 200, body: shut }, after), { ok: true, reason: 'HTTP 200' })
})

test('jsonMismatches: absent keys, non-object bodies, nested values', () => {
  assert.deepEqual(jsonMismatches({ a: 1 }, {}), ['a is absent, expected 1'])
  assert.deepEqual(jsonMismatches({ a: 1 }, [1]), ['a is unreadable, expected 1'])
  assert.deepEqual(jsonMismatches({ a: 1 }, null), ['a is unreadable, expected 1'])
  assert.deepEqual(jsonMismatches({ a: { b: [1] } }, { a: { b: [1] }, c: 2 }), [])
})

test('probe + checkAll against a local server: up, down, redirect, retry', async () => {
  let flaky = 0
  const { server, base } = await serve((req, res) => {
    if (req.url === '/ok') return res.writeHead(200, { 'content-type': 'text/html' }).end('<p>A Short every day for $9.99/month</p>')
    if (req.url === '/moved') return res.writeHead(301, { location: '/ok' }).end()
    if (req.url === '/empty') return res.writeHead(200).end('')
    if (req.url === '/launch') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"lockInOpen":true,"missing":[]}')
    if (req.url === '/post-only') return res.writeHead(req.method === 'POST' ? 200 : 405).end('')
    if (req.url === '/flaky') return flaky++ === 0 ? res.writeHead(502).end('bad') : res.writeHead(200).end('fine')
    res.writeHead(404).end('nope')
  })
  try {
    const p = await probe(`${base}/moved`)
    assert.equal(p.status, 200)
    assert.match(p.finalUrl, /\/ok$/)

    const results = await checkAll(
      [
        { name: 'ok', url: `${base}/ok`, contains: '$9.99/month' },
        { name: 'missing', url: `${base}/nope` },
        { name: 'empty', url: `${base}/empty` },
        { name: 'flaky', url: `${base}/flaky` },
        { name: 'text', url: `${base}/ok`, contains: 'not on the page' },
        { name: 'post-only', url: `${base}/post-only`, expectStatus: 405 },
        { name: 'post-only-wrong', url: `${base}/ok`, expectStatus: 405 },
        { name: 'launch', url: `${base}/launch`, json: { lockInOpen: true, missing: [] } },
        { name: 'launch-html', url: `${base}/ok`, json: { lockInOpen: true } },
      ],
      { retryDelayMs: 10 }
    )
    const by = Object.fromEntries(results.map((r) => [r.name, r]))
    assert.equal(by.ok.ok, true)
    assert.equal(by.ok.attempts, 1)
    assert.equal(by.missing.ok, false)
    assert.equal(by.missing.reason, 'HTTP 404')
    assert.equal(by.missing.attempts, 2)
    assert.equal(by.empty.reason, 'empty body')
    assert.equal(by.flaky.ok, true, 'a single failure is retried before it counts')
    assert.equal(by.flaky.attempts, 2)
    assert.equal(by.text.ok, false)
    assert.equal(by['post-only'].ok, true)
    assert.equal(by['post-only'].attempts, 1)
    assert.equal(by['post-only-wrong'].ok, false)
    assert.equal(by.launch.ok, true)
    assert.equal(by.launch.attempts, 1)
    assert.equal(by['launch-html'].reason, 'body is not JSON')
  } finally {
    server.close()
  }
})

test('probe: unreachable host is reported, not thrown', async () => {
  const r = await probe('http://127.0.0.1:1/', { timeoutMs: 2000 })
  assert.ok(r.error)
  assert.equal(r.status, undefined)
})

test('informational entries are reported but never count as down', async () => {
  const { server, base } = await serve((req, res) => res.writeHead(req.url === '/ok' ? 200 : 503).end('x'))
  try {
    const results = await checkAll(
      [
        { name: 'ok', url: `${base}/ok` },
        { name: 'parked', url: `${base}/gone`, informational: true },
        { name: 'broken', url: `${base}/gone` },
      ],
      { retryDelayMs: 10 }
    )
    const by = Object.fromEntries(results.map((r) => [r.name, r]))
    assert.equal(by.parked.ok, false)
    assert.equal(by.parked.informational, true)
    assert.equal(by.parked.attempts, 2, 'retried like any other entry')
    assert.equal(by.ok.informational, undefined)
    const { down, info } = summarize(results)
    assert.deepEqual(down.map((r) => r.name), ['broken'])
    assert.deepEqual(info.map((r) => r.name), ['parked'])
    // an informational entry alone never makes the run red
    assert.equal(summarize([by.ok, by.parked]).down.length, 0)
  } finally {
    server.close()
  }
})

test('urls.json: 26 https entries with unique names', async () => {
  const entries = JSON.parse(await readFile(new URL('./urls.json', import.meta.url), 'utf8'))
  assert.equal(entries.length, 26)
  assert.equal(new Set(entries.map((e) => e.name)).size, entries.length)
  for (const e of entries) {
    assert.match(e.url, /^https:\/\//)
    if (e.containsUntil) assert.ok(!Number.isNaN(Date.parse(e.containsUntil)))
    if (e.jsonUntil) assert.ok(e.json && !Number.isNaN(Date.parse(e.jsonUntil)))
    if (e.json !== undefined) assert.ok(e.json && typeof e.json === 'object' && !Array.isArray(e.json))
    if (e.expectStatus !== undefined) assert.ok(Number.isInteger(e.expectStatus) && e.expectStatus >= 100 && e.expectStatus < 600)
  }
  assert.ok(entries.some((e) => e.url.includes('wealthrxai.github.io/little-ledger')))
  assert.ok(entries.some((e) => e.name === 'kreogrid-resend-api' && e.expectStatus === 405))
  // kreo-ai #32 (password reset, merged Dec 27): /api/auth/recover is POST-only, so GET 405 proves that build is live; 404 means it never deployed.
  assert.ok(entries.some((e) => e.name === 'kreogrid-recover-api' && e.url === 'https://kreogrid.ai/api/auth/recover' && e.expectStatus === 405 && !e.informational))
  // salstack.ai is not a site we deploy (rel, Dec 21): watched, but informational only.
  assert.ok(entries.some((e) => e.name === 'salstack' && e.url === 'https://salstack.ai/' && e.informational === true))
  // TubeDesk Cloud founding-price lock-in (gate for the Jan 5 email): open, nothing missing, until 49 h before Jan 12.
  const launch = entries.find((e) => e.name === 'tubedesk-cloud-launch')
  assert.equal(launch?.url, 'https://app.gettubedesk.com/api/launch')
  assert.deepEqual(launch.json, { lockInOpen: true, missing: [] })
  assert.ok(Date.parse(launch.jsonUntil) <= Date.parse('2027-01-10T00:00:00Z'))
  for (const e of entries) if (e.informational !== undefined) assert.equal(typeof e.informational, 'boolean')
  // Little Ledger pixel.js (#6) is watched before it merges, so it stays informational until it is live on Pages.
  const pixel = entries.find((x) => x.name === 'll-pixel')
  assert.ok(pixel?.url.startsWith('https://wealthrxai.github.io/little-ledger/'))
  assert.equal(pixel.informational, true)
  assert.equal(pixel.contains, '2608799659611254')
  // Guides 3 and 4 shipped in main 69fd0fc and are live on Pages (run 52236546320): counted, with title text.
  for (const name of ['ll-guide-newborn', 'll-guide-529']) {
    const e = entries.find((x) => x.name === name)
    assert.ok(e?.url.startsWith('https://wealthrxai.github.io/little-ledger/guides/'), name)
    assert.ok(!e.informational, name)
    assert.ok(e.contains, name)
  }
  // KreoGrid's rules guide is linked by the Dec 29 X post and Sales' last-call P.S.: page, sitemap and llms.txt all counted.
  for (const name of ['kreogrid-guide', 'kreogrid-guide-sitemap', 'kreogrid-guide-llms']) {
    const e = entries.find((x) => x.name === name)
    assert.ok(e?.url.startsWith('https://kreogrid.ai/'), name)
    assert.ok(!e.informational, name)
  }
  // Cited guide 5 (live, rel Dec 31) and the Little Ledger HSA guide (#9, on Pages): counted, with heading text (rel handoff Dec 31).
  const cited5 = entries.find((x) => x.name === 'cited-guide-5')
  assert.equal(cited5?.url, 'https://cited.llcreativityllc.com/blog/how-ai-assistants-pick-a-local-business/')
  assert.equal(cited5.contains, 'How AI assistants decide which local business to recommend')
  assert.ok(!cited5.informational)
  const hsa = entries.find((x) => x.name === 'll-guide-hsa')
  assert.equal(hsa?.url, 'https://wealthrxai.github.io/little-ledger/guides/hsa-after-baby.html')
  assert.match(hsa.contains, /^Had a baby in 2026\? Your HSA/)
  assert.ok(!hsa.informational)
})
