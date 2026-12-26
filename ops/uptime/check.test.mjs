import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { judge, probe, checkAll, summarize } from './check.mjs'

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

test('probe + checkAll against a local server: up, down, redirect, retry', async () => {
  let flaky = 0
  const { server, base } = await serve((req, res) => {
    if (req.url === '/ok') return res.writeHead(200, { 'content-type': 'text/html' }).end('<p>A Short every day for $9.99/month</p>')
    if (req.url === '/moved') return res.writeHead(301, { location: '/ok' }).end()
    if (req.url === '/empty') return res.writeHead(200).end('')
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

test('urls.json: 16 https entries with unique names', async () => {
  const entries = JSON.parse(await readFile(new URL('./urls.json', import.meta.url), 'utf8'))
  assert.equal(entries.length, 16)
  assert.equal(new Set(entries.map((e) => e.name)).size, entries.length)
  for (const e of entries) {
    assert.match(e.url, /^https:\/\//)
    if (e.containsUntil) assert.ok(!Number.isNaN(Date.parse(e.containsUntil)))
    if (e.expectStatus !== undefined) assert.ok(Number.isInteger(e.expectStatus) && e.expectStatus >= 100 && e.expectStatus < 600)
  }
  assert.ok(entries.some((e) => e.url.includes('wealthrxai.github.io/little-ledger')))
  assert.ok(entries.some((e) => e.name === 'kreogrid-resend-api' && e.expectStatus === 405))
  // salstack.ai is not a site we deploy (rel, Dec 21): watched, but informational only.
  assert.ok(entries.some((e) => e.name === 'salstack' && e.url === 'https://salstack.ai/' && e.informational === true))
  for (const e of entries) if (e.informational !== undefined) assert.equal(typeof e.informational, 'boolean')
  // Cited guide 5 goes in only once cited #6 is live, or the run turns red.
  assert.ok(!entries.some((e) => e.url.includes('/blog/how-ai-assistants-pick-a-local-business')))
})
