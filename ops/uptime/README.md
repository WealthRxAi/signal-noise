# Uptime check

`.github/workflows/uptime.yml` runs every 30 minutes (at :09 and :39 past each hour, UTC) on GitHub's runners, which have open network access. It checks every site in `urls.json`.

A site counts as **up** when it answers HTTP 200 with a non-empty body after redirects. If its entry has `contains`, the page must also hold that text, until `containsUntil` (used for the KreoGrid founder offer, which ends Dec 31). An entry with `expectStatus` passes on exactly that status instead (used for `kreogrid-resend-api`: a GET to the POST-only `/api/auth/resend` answers 405 only once kreo-ai #31's build is deployed, and `kreogrid-recover-api`: the same for the POST-only `/api/auth/recover` from kreo-ai #32, the password-reset email; 404 there means #32 never deployed). An entry with `json` needs the body to be JSON whose listed top-level keys equal those values exactly, until `jsonUntil`; a mismatch names each key, its value and the expected one. Used for `tubedesk-cloud-launch` (https://app.gettubedesk.com/api/launch, public, no sign-in, never shows a key): it must say `lockInOpen: true` and `missing: []`, which proves the founding-price lock-in card will show on Plan and billing before the Jan 5 founding-price email. The app closes the lock-in 49 h before the paid date (Jan 12, 2027), so after `jsonUntil` (Jan 9 12:00 UTC) only the 200 is checked. A failure is retried once, 10 s later, before it counts. A red run means at least one site is down.

An entry with `informational: true` is checked and reported the same way, but never counts as down and never turns the run red. A failure shows as a `::warning` ("UNREACHABLE (info only)"), a ⚪ row in the summary and a name in `unreachable_info` in `results.json`. It is used for `salstack` (https://salstack.ai/): a Squarespace-registered domain that no WealthRxAi repo deploys, whose status the cloud agents cannot fetch, so a failure there means "status unknown", not an outage.

No secrets are used. This repo is public, so the runs cost nothing.

## Reading it (Reliability)

```sh
# Latest run: conclusion (success = all up, failure = something down)
gh api "repos/WealthRxAi/signal-noise/actions/workflows/uptime.yml/runs?per_page=1" \
  --jq '.workflow_runs[0] | {conclusion, created_at, html_url, id: .id}'

# Which sites: the check run's annotations (one error per down site + one notice summary)
RUN=<id from above>
CR=$(gh api "repos/WealthRxAi/signal-noise/actions/runs/$RUN/jobs" --jq '.jobs[0].id')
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
