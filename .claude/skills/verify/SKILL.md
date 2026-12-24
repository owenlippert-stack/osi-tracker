---
name: verify
description: Runs the real OSI tracker Worker locally and checks the site and the Slack alert end to end. Use after any change to src/, public/ or wrangler.toml, before calling the work done or opening a pull request. Not needed for docs-only changes.
---

1. Run `npm install` if `node_modules` is missing.
2. Run `node "${CLAUDE_SKILL_DIR}/e2e.mjs"` (a few seconds). It starts the Worker
   with `wrangler dev` from a temporary copy, sends alerts to a fake Slack, and
   prints each check plus the exact message Slack would receive.
3. If you changed behaviour the script does not cover, exercise that behaviour in
   the running app too. Add a check to the script if it is worth keeping.
4. If you changed `public/index.html`, serve it with
   `npx wrangler dev --var SLACK_WEBHOOK_URL:http://127.0.0.1:9/` and look at it in
   a browser at phone width, including a deep link such as `/?c=MMR`. The script
   does not run the page's JavaScript.
5. Report what you ran and what you saw. If something could not be run, say so.

Never verify against the deployed Worker: opening `/run-alert` there can post to
the real Slack channel, and it replaces the saved baseline.
