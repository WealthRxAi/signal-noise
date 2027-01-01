#!/usr/bin/env node
// Keeps the uptime check on its 30-minute grid when GitHub's cron does not.
//
// GitHub's `schedule` trigger is best-effort: on this repo it drifted to one
// run every 4 to 8 hours (Dec 24 to Jan 1). So every run on main ends by
// dispatching the next run itself (workflow_dispatch is the one event a
// workflow's own GITHUB_TOKEN is allowed to start). The dispatched run waits
// for the next :09 or :39 UTC slot, checks, and dispatches the next one. The
// cron line stays as the restart path: if the relay ever breaks, the next
// scheduled run checks at once and starts a new relay. The workflow's
// concurrency group keeps one run going and one waiting at most.
//
//   node ops/uptime/relay.mjs wait   sleep until the next slot (chained runs only)
//   node ops/uptime/relay.mjs plan   decide whether to dispatch the next run;
//                                    writes relay=true|false and hops=<n|''>
//                                    to $GITHUB_OUTPUT
//
// Stop switch: set the repository variable UPTIME_RELAY to `off`
// (Settings > Secrets and variables > Actions > Variables). No secrets used.

import { appendFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export const SLOT_MINUTES = [9, 39]

/**
 * Seconds from `now` to the next :09 / :39 UTC slot that is more than
 * `minLeadSeconds` away. A run that starts seconds after a slot (the run that
 * dispatched it has just checked at that slot) waits for the following one.
 */
export function secondsUntilNextSlot(now = new Date(), { minutes = SLOT_MINUTES, minLeadSeconds = 60 } = {}) {
  const t = now.getTime()
  const hour = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours())
  for (let h = 0; h <= 2; h++) {
    for (const m of [...minutes].sort((a, b) => a - b)) {
      const slot = hour + h * 3600_000 + m * 60_000
      if (slot - t > minLeadSeconds * 1000) return Math.ceil((slot - t) / 1000)
    }
  }
  throw new Error('no slot found')
}

/**
 * Whether this run should dispatch the next one.
 *   event     github.event_name
 *   ref       github.ref
 *   hopsLeft  the `hops` input ('' = no limit)
 *   relayVar  vars.UPTIME_RELAY ('off' stops the relay)
 * Pull-request runs never relay. On main the relay runs with no limit. On any
 * other branch it runs only with a hop count (for testing a change without
 * starting an endless relay there), and stops when the count reaches 0.
 */
export function relayPlan({ event, ref, hopsLeft = '', relayVar = '' }) {
  if (String(relayVar).trim().toLowerCase() === 'off') return { relay: false, hops: '', reason: 'UPTIME_RELAY is off' }
  if (event !== 'schedule' && event !== 'workflow_dispatch') return { relay: false, hops: '', reason: `event ${event} never relays` }
  const hops = String(hopsLeft ?? '').trim()
  if (hops === '') {
    if (ref === 'refs/heads/main') return { relay: true, hops: '', reason: 'main: relay with no limit' }
    return { relay: false, hops: '', reason: `${ref}: relays only with a hop count` }
  }
  const n = Number(hops)
  if (!Number.isInteger(n) || n < 0) return { relay: false, hops: '', reason: `bad hop count "${hops}"` }
  if (n === 0) return { relay: false, hops: '', reason: 'hop count reached 0' }
  return { relay: true, hops: String(n - 1), reason: `${n - 1} hop(s) left after this one` }
}

async function main(cmd) {
  if (cmd === 'wait') {
    const s = secondsUntilNextSlot()
    const at = new Date(Date.now() + s * 1000).toISOString()
    console.log(`Chained run: waiting ${s} s for the ${at} slot`)
    await new Promise((r) => setTimeout(r, s * 1000))
    return
  }
  if (cmd === 'plan') {
    const plan = relayPlan({
      event: process.env.EVENT,
      ref: process.env.REF,
      hopsLeft: process.env.HOPS,
      relayVar: process.env.UPTIME_RELAY,
    })
    console.log(`Relay: ${plan.relay ? 'dispatch the next run' : 'stop'} (${plan.reason})`)
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `relay=${plan.relay}\nhops=${plan.hops}\n`)
    return
  }
  console.error('usage: relay.mjs wait|plan')
  process.exit(2)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv[2])
