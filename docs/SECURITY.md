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
| Any internet visitor | Every URL on the Worker, including `/run-alert` | No |
| Anyone who can push to `main` | Code, data and thresholds | Yes |
| Whoever controls `DATA_CSV_URL`, if it is set | Values and country names placed in Slack messages | Only as far as that host is |
| Cloudflare and Slack | Secrets, stored baseline, messages | Yes |

## Rules
- `SLACK_WEBHOOK_URL` lives only in Cloudflare secrets, or in the git-ignored
  `.dev.vars` locally. Never commit, log or return it in a response.
- Any new route that sends a message or writes to KV must check a secret first.
- Treat the CSV as untrusted input if it ever comes from an outside URL.

## Known gaps
- **`/run-alert` has no key check**, although a comment in the code mentions one. Any
  visitor can run the alert early and replace the baseline. They cannot choose the
  message text or read the webhook.
- **The baseline is replaced before Slack accepts the message**, and the response is
  not checked. If Slack is down, that alert is lost.
- **A failed data download is saved as an empty baseline**, so a change that lands
  around then is never reported.

Remove an entry here in the same pull request that fixes it.

## Not a concern here
Visitors reading the data files, cross-origin reads of public data, and login or
session issues (there are none).
