---
name: qa-rerun
description: Replay the frontend QA harness in .qa/run.js against the running dev server and summarize any new findings vs .qa/REPORT.md. Use after touching client code, CSS, or routing — especially global.css sidebar/intelligence-panel rules or SettingsPage.tsx.
---

# /qa-rerun

The frontend QA harness is `node .qa/run.js` (a Playwright-driven smoke that hits every route at desktop + mobile viewports, captures console errors, drives chat/practice/profile/settings flows). `.qa/REPORT.md` is its last written report.

## Steps

1. **Confirm the server is up** — `curl -fsS http://127.0.0.1:3060/api/health`. If not, ask the user to run `/dev-up` first.
2. **Run the harness** — `node .qa/run.js`. It writes a fresh `.qa/report.json` and `.qa/REPORT.md` (or whatever that file does — read the top of `.qa/run.js` first if anything has changed).
3. **Diff vs prior** — compare the new report against `.qa/REPORT.md` (committed). Report:
   - Findings that existed before and still fail (no change)
   - Findings that existed before but now pass (regression-fixed — celebrate briefly)
   - Brand-new findings (likely regressions from the changes since last run)
4. **Severity-ordered action list** — HIGH first. For each HIGH, name the file and line range, and recommend the minimal fix.

If `.qa/run.js` is missing or has been deleted, tell the user the harness isn't checked in and offer to recreate a minimal Playwright smoke.

## Don't

- Don't auto-fix QA findings during a rerun — surface them and let the user decide which to address. Fixes go through `/verify` after each one.
- Don't silently reformat `.qa/REPORT.md` — it should reflect the harness output, not the assistant's interpretation.
