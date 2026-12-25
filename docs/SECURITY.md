# Security model

Written so that reviews focus on what matters here and skip what doesn't.

## What we protect
1. **The Slack webhook URL.** Anyone who has it can post to the channel.
2. **Trust in the alerts.** A false, repeated or missing alert is the worst realistic outcome.
3. **The accuracy of the published data**, which carries Opposition International's name.

Everything else is public by design: the site, both data files and this repository.
There are no user accounts and no personal data is collected.

## Who can do what
| Who | Can reach | Trusted? |
|---|---|---|
| Any internet visitor | Every URL on the Worker. `/run-alert` refuses them without the key | No |
| Anyone with `RUN_ALERT_KEY` | Can run the alert early and replace the baseline | Yes |
| Anyone who can push to `main` | Code, data and thresholds | Yes |
| Whoever controls `DATA_CSV_URL`, if it is set | Values and country names placed in Slack messages | Only as far as that host is |
| Cloudflare and Slack | Secrets, stored baseline, messages | Yes |

## Rules
- `SLACK_WEBHOOK_URL` and `RUN_ALERT_KEY` live only in Cloudflare secrets, or in the
  git-ignored `.dev.vars` locally. Never commit, log or return them in a response.
- `/run-alert` stays locked when `RUN_ALERT_KEY` is not set. The cron never needs the key.
- Any new route that sends a message or writes to KV must check a secret first.
- Replace the saved baseline only after the data has been checked and Slack has
  accepted the message. Otherwise a failure silently loses an alert.
- Treat the CSV as untrusted input if it ever comes from an outside URL.

## Known gaps
None known. List new ones here, and remove an entry in the same pull request that fixes it.

## Not a concern here
Visitors reading the data files, cross-origin reads of public data, and login or
session issues (there are none).
