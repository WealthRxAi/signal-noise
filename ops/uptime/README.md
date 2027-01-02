# Uptime check

`.github/workflows/uptime.yml` runs every 30 minutes (at :09 and :39 past each hour, UTC) on GitHub's runners, which have open network access. It checks every site in `urls.json`.

### How the 30 minutes are kept (the relay)

GitHub's `schedule` trigger is best-effort. On this repo it drifted to one run every 4 to 8 hours (Dec 24 to Jan 1: 10:55Z, 02:41Z, 21:51Z, 15:43Z…), so the cron line alone cannot keep the grid. Each run on `main` therefore ends with a `relay` job that dispatches the next run (`workflow_dispatch` with `chain=true`; it is the one event a workflow's own `GITHUB_TOKEN` may start, so no secret is needed). That run waits for the next :09/:39 slot (`relay.mjs wait`, at most 31 min), checks, and relays again. So the run list shows one run per slot; each run's check happens near the end of the run, at its slot (`results.json` has `checked_at`).

- **Restart path:** the cron line stays. If a dispatch ever fails (the relay job retries 3 times, then goes red), the next scheduled run checks at once and starts a new relay.
- **No pile-up:** the concurrency group `uptime` allows one run going and one queued; a newer queued run replaces the older. A cron run that lands while the relay is alive shows as **cancelled**: expected, ignore it. PR runs use their own group and never relay.
- **A red check still relays** (the relay job runs unless the run was cancelled), so an outage does not stop the watch.
- **Stop switch:** set the repository variable `UPTIME_RELAY` to `off` (Settings → Secrets and variables → Actions → Variables); runs then come only from cron. Delete the variable to resume; the next cron run restarts the relay.
- **Testing on a branch:** the relay only runs without a limit on `main`. On any other branch, dispatch with a hop count, e.g. `gh api -X POST repos/WealthRxAi/signal-noise/actions/workflows/uptime.yml/dispatches -f ref=<branch> -f 'inputs[hops]=1'` runs a check now, relays one more run that waits for the slot and checks, then stops.
- This repo is public, so the runner minutes (about one runner all day, mostly waiting) cost nothing.

A site counts as **up** when it answers HTTP 200 with a non-empty body after redirects. If its entry has `contains`, the page must also hold that text, until `containsUntil` (used for the KreoGrid founder offer, which ends Dec 31). An entry with `expectStatus` passes on exactly that status instead (used for `kreogrid-resend-api`: a GET to the POST-only `/api/auth/resend` answers 405 only once kreo-ai #31's build is deployed, and `kreogrid-recover-api`: the same for the POST-only `/api/auth/recover` from kreo-ai #32, the password-reset email; 404 there means #32 never deployed). An entry with `json` needs the body to be JSON whose listed top-level keys equal those values exactly, until `jsonUntil`; a mismatch names each key, its value and the expected one. Used for `tubedesk-cloud-launch` (https://app.gettubedesk.com/api/launch, public, no sign-in, never shows a key): it must say `lockInOpen: true` and `missing: []`, which proves the founding-price lock-in card will show on Plan and billing before the Jan 5 founding-price email. The app closes the lock-in 49 h before the paid date (Jan 12, 2027), so after `jsonUntil` (Jan 9 12:00 UTC) only the 200 is checked. A failure is retried once, 10 s later, before it counts. A red run means at least one site is down.

An entry with `informational: true` is checked and reported the same way, but never counts as down and never turns the run red. A failure shows as a `::warning` ("UNREACHABLE (info only)"), a ⚪ row in the summary and a name in `unreachable_info` in `results.json`. It is used for `salstack` (https://salstack.ai/): a Squarespace-registered domain that no WealthRxAi repo deploys, whose status the cloud agents cannot fetch, so a failure there means "status unknown", not an outage.

No secrets are used. This repo is public, so the runs cost nothing.

## Reading it (Reliability)

```sh
# Latest finished run: conclusion (success = all up, failure = something down).
# The newest run is usually still waiting for its slot, and cron runs the relay
# replaced show as cancelled, so skip both.
gh api "repos/WealthRxAi/signal-noise/actions/workflows/uptime.yml/runs?status=completed&per_page=10" \
  --jq '[.workflow_runs[] | select(.conclusion != "cancelled")][0] | {conclusion, event, updated_at, html_url, id: .id}'

# Is the relay alive? Finished runs in the last 2 h (expect about 4)
gh api "repos/WealthRxAi/signal-noise/actions/workflows/uptime.yml/runs?status=completed&per_page=20" \
  --jq "[.workflow_runs[] | select(.conclusion != \"cancelled\" and .updated_at > \"$(date -u -d '2 hours ago' +%FT%TZ)\")] | length"

# Which sites: the check job's annotations (one error per down site + one notice summary)
RUN=<id from above>
CR=$(gh api "repos/WealthRxAi/signal-noise/actions/runs/$RUN/jobs" --jq '.jobs[] | select(.name == "check") | .id')
gh api "repos/WealthRxAi/signal-noise/check-runs/$CR/annotations" --jq '.[] | [.annotation_level, .title, .message] | @tsv'

# Full per-site detail (status, ms, bytes): the job log
gh api "repos/WealthRxAi/signal-noise/actions/jobs/$CR/logs" | grep -E ' (UP|DOWN) '
```

`results.json` with the same detail is also attached to each run as the `uptime-results` artifact (kept 7 days).

## Changing the list

KreoGrid's rules guide (`/faceless-shorts-monetization-rules`) is checked three ways, all counted: the page (`kreogrid-guide`), its `<loc>` in `sitemap.xml` (`kreogrid-guide-sitemap`) and its link in `llms.txt` (`kreogrid-guide-llms`). The Dec 29 @Kreogrid X post and Sales' Dec 28–29 last-call P.S. both link it.

Little Ledger's Meta pixel (`ll-pixel`, `pixel.js` must name pixel 2608799659611254) is `informational` until little-ledger #6 is merged and live on Pages; before that it shows ⚪ (404). Once it shows ✅, remove `"informational": true` and update the test. Guides 3 and 4 (`ll-guide-newborn`, `ll-guide-529`) shipped in little-ledger main 69fd0fc, are live on Pages, and are counted by title text; Sales' class-leader P.S. links guide 4.

The Cited guide (`https://cited.llcreativityllc.com/blog/how-ai-assistants-pick-a-local-business/`) is left out on purpose until cited #6 is merged and live; add it then.

Edit `urls.json` (name, url, optional `contains`, `containsUntil`, `json`, `jsonUntil`, `expectStatus` and `informational`) and update the count in `check.test.mjs`. Scheduled runs only start from `main`, so the change takes effect once merged; a PR touching these files runs the check once on the PR.
