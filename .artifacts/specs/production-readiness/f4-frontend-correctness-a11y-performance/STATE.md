## Progress

- **Feature:** f4-frontend-correctness-a11y-performance
- **Phase:** implement
- **Next:** T-1
- **Blockers:** none

## Notes

- Fourth and final feature from the production-readiness split; ships last, after F1, F2, and F3.
- Grounded in `.artifacts/research/production-readiness-audit.md`, including its second-pass section, and in a fresh evidence pass over the client, the browser harness report, and the server's authentication routes.
- Scope: 13 tasks across 8 slices, 45 acceptance criteria.
- Two items the earlier QA report raised are already closed and are recorded as such: the practice page's recent-attempts list shows the question text, and the recorded client typecheck error no longer exists — both typechecks are clean.
- Three open questions were put to the user and answered: the announcement-count timer is kept as a fallback for when the event stream is down, and the client tests get their own suite rather than joining the server suite. The third question — which token to darken — was answered before the second evidence pass and is superseded by the measurement recorded below.
- The largest defect found in this feature is not cosmetic: the cohort provider is never mounted, so the assignments and announcements pages cannot function at all.
- Two reported defects were checked against the source and rejected:
  - The mobile layout regression the project guidance warns about is **not** present. It is already fixed at `client/src/styles/global.css:5438`, where the consolidated `@media (max-width: 759px)` block hides both the sidebar and the intelligence panel and wins the cascade by source order. The layout task was removed from this feature.
  - The `--accent` token passes the threshold — measured at 7.50 to 1 in the light theme and 5.83 to 1 in the dark theme. The tokens that actually fail are the amber accent, the warning token, the synthesis colour, and the low-emphasis text token; the paraphrase chip's text colour is defined by the amber accent through a named alias, not by `--accent`. T-6 corrects those four and leaves `--accent` alone.
- The second evidence pass added three items to this feature:
  - T-7 makes the upload drop zone a focusable control that opens the file picker from the keyboard, and removes the settings page's password section — which collects two passwords no control can submit, the application having no password-change endpoint — and the two-factor row, which describes an action the application does not perform. The password section is removed rather than completed, because completing it would add a password-change endpoint, an authentication feature outside this scope.
  - T-12 distinguishes a failed session lookup from a signed-out one: only an unauthorized response clears the signed-in user, and every other failure keeps the session in place and surfaces a message. It depends on T-3's status-carrying failure.
  - T-13 adds the client test suite, which runs as its own script and is wired into the repository's test command.
