# Uptime check

`.github/workflows/uptime.yml` runs every 30 minutes (at :09 and :39 past each hour, UTC) on GitHub's runners, which have open network access. It checks every site in `urls.json`.

A site counts as **up** when it answers HTTP 200 with a non-empty body after redirects. If its entry has `contains`, the page must also hold that text, until `containsUntil` (used for the KreoGrid founder offer, which ends Dec 31). An entry with `expectStatus` passes on exactly that status instead (used for `kreogrid-resend-api`: a GET to the POST-only `/api/auth/resend` answers 405 only once kreo-ai #31's build is deployed). A failure is retried once, 10 s later, before it counts. A red run means at least one site is down.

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

The Cited guide (`https://cited.llcreativityllc.com/blog/how-ai-assistants-pick-a-local-business/`) is left out on purpose until cited #6 is merged and live; add it then.

Edit `urls.json` (name, url, optional `contains`, `containsUntil`, `expectStatus` and `informational`) and update the count in `check.test.mjs`. Scheduled runs only start from `main`, so the change takes effect once merged; a PR touching these files runs the check once on the PR.
