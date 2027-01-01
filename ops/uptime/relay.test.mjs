import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { secondsUntilNextSlot, relayPlan } from './relay.mjs'

const at = (iso) => new Date(iso)

test('next slot: :09 and :39 UTC', () => {
  assert.equal(secondsUntilNextSlot(at('2027-01-01T18:00:00Z')), 9 * 60)
  assert.equal(secondsUntilNextSlot(at('2027-01-01T18:20:00Z')), 19 * 60)
  assert.equal(secondsUntilNextSlot(at('2027-01-01T18:50:00Z')), 19 * 60)
})

test('next slot: a run started just after a slot waits for the following one (no double check)', () => {
  // The previous run checked at 18:39 and dispatched; this one starts 20 s later.
  assert.equal(secondsUntilNextSlot(at('2027-01-01T18:39:20Z')), 29 * 60 + 40)
  // Exactly on a slot, or less than a minute before it, also skips to the next.
  assert.equal(secondsUntilNextSlot(at('2027-01-01T18:39:00Z')), 30 * 60)
  assert.equal(secondsUntilNextSlot(at('2027-01-01T18:38:30Z')), 30 * 60 + 30)
})

test('next slot: never waits longer than 31 minutes (fits the job timeout)', () => {
  for (let s = 0; s < 3600; s += 7) {
    const wait = secondsUntilNextSlot(new Date(Date.UTC(2027, 0, 1, 23, 0, s)))
    assert.ok(wait > 60 && wait <= 31 * 60, `wait ${wait} s at second ${s}`)
  }
})

test('next slot: rolls over the hour, the day and the year', () => {
  assert.equal(secondsUntilNextSlot(at('2026-12-31T23:45:00Z')), 24 * 60) // 2027-01-01T00:09Z
})

test('relay: main runs relay with no limit, from cron and from dispatch', () => {
  for (const event of ['schedule', 'workflow_dispatch']) {
    const p = relayPlan({ event, ref: 'refs/heads/main' })
    assert.equal(p.relay, true)
    assert.equal(p.hops, '')
  }
})

test('relay: pull requests and other events never relay', () => {
  assert.equal(relayPlan({ event: 'pull_request', ref: 'refs/pull/6/merge' }).relay, false)
  assert.equal(relayPlan({ event: 'pull_request', ref: 'refs/heads/main', hopsLeft: '3' }).relay, false)
  assert.equal(relayPlan({ event: 'push', ref: 'refs/heads/main' }).relay, false)
})

test('relay: other branches relay only with a hop count, which counts down to 0', () => {
  const ref = 'refs/heads/jarvis/uptime-relay-30min'
  assert.equal(relayPlan({ event: 'workflow_dispatch', ref }).relay, false)
  assert.deepEqual(relayPlan({ event: 'workflow_dispatch', ref, hopsLeft: '2' }), { relay: true, hops: '1', reason: '1 hop(s) left after this one' })
  assert.equal(relayPlan({ event: 'workflow_dispatch', ref, hopsLeft: '1' }).hops, '0')
  assert.equal(relayPlan({ event: 'workflow_dispatch', ref, hopsLeft: '0' }).relay, false)
  assert.equal(relayPlan({ event: 'workflow_dispatch', ref, hopsLeft: 'x' }).relay, false)
  assert.equal(relayPlan({ event: 'workflow_dispatch', ref, hopsLeft: '-1' }).relay, false)
})

test('relay: UPTIME_RELAY=off stops it everywhere', () => {
  assert.equal(relayPlan({ event: 'schedule', ref: 'refs/heads/main', relayVar: 'off' }).relay, false)
  assert.equal(relayPlan({ event: 'workflow_dispatch', ref: 'refs/heads/main', relayVar: ' OFF ' }).relay, false)
  assert.equal(relayPlan({ event: 'schedule', ref: 'refs/heads/main', relayVar: 'on' }).relay, true)
})

test('workflow: wiring the relay depends on', async () => {
  const yml = await readFile(new URL('../../.github/workflows/uptime.yml', import.meta.url), 'utf8')
  // cron stays as the restart path
  assert.match(yml, /cron: '9,39 \* \* \* \*'/)
  // chained runs wait for the slot before checking
  assert.match(yml, /if: \$\{\{ inputs\.chain \}\}\s+run: node ops\/uptime\/relay\.mjs wait/)
  // the relay job runs after a red check too, but not after a cancel
  assert.match(yml, /needs: check\s+if: \$\{\{ !cancelled\(\) && github\.event_name != 'pull_request' \}\}/)
  // dispatches the same workflow on the same branch, marked as chained
  assert.match(yml, /actions\/workflows\/uptime\.yml\/dispatches/)
  assert.match(yml, /inputs\[chain\]=true/)
  // only the relay job may dispatch; the check job stays read-only
  assert.match(yml, /\n  relay:[\s\S]*?permissions:\s+contents: read\s+actions: write/)
  // a PR run gets its own concurrency group, so it never waits behind the relay
  assert.match(yml, /group: \$\{\{ github\.event_name == 'pull_request' && format\('uptime-pr-\{0\}', github\.event\.pull_request\.number\) \|\| 'uptime' \}\}/)
  assert.match(yml, /cancel-in-progress: false/)
})
