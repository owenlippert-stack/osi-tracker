# OSI tracker

One Cloudflare Worker (`src/worker.js`) with two jobs: serve the public tracker site
in `public/`, and on a 9am Toronto schedule (meant to be weekdays) post to Slack when a monitored country's
V-Dem indicator has moved by `THRESHOLD` or more since the previous run. No build step.

## Commands
- `npm run dev`: run locally.
- `npm test`: alert tests against the real `src/worker.js`, including failure paths.
- `npm run test:alert`: older logic test. It tests its own copy of the alert
  functions, so a pass says nothing about edits to `src/worker.js`.
- `/verify`: runs the real Worker end to end. Do this before calling a change to
  `src/`, `public/` or `wrangler.toml` done.

## Rules
- Pushing to `main` is meant to deploy (SETUP.md, Part 2). Work on a branch, run
  `/code-review` on it, then open a pull request.
- Never open `/run-alert` on the deployed Worker to test something. It can post to the
  real Slack channel and it replaces the saved baseline.
- Stay on Cloudflare's free tier, with no paid services or LLM calls at runtime.
- Silence means "nothing moved". Never add routine or "all clear" Slack messages.
- Keep the V-Dem CC-BY attribution, and the statement that OSI is not an official
  V-Dem index, wherever the data is shown.
- The owner works from a phone. Setup instructions must not need a terminal.

## Easy to get wrong
- `public/vdem_current.csv` feeds only the alert. The site reads `public/osi_selfscan.json`.
- Cloudflare cron counts 1 as Sunday, unlike standard cron. Use day names (`MON-FRI`).
- Two cron times cover daylight saving. `isNineAmToronto()` drops the extra tick.
- `SITE_BASE` is set in the Cloudflare dashboard, not in `wrangler.toml`. `keep_vars`
  stops deploys from deleting it, but anything listed under `[vars]` still wins.
- The KV binding has no `id` on purpose; Cloudflare creates it on deploy. This needs Wrangler 4.

Read `docs/SECURITY.md` before touching `/run-alert`, secrets, or where data is loaded from.
