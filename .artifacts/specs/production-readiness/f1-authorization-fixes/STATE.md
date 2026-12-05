## Progress

- **Feature:** f1-authorization-fixes
- **Phase:** implement
- **Next:** T-1
- **Blockers:** none

## Notes

- First of four features from the production-readiness split; ships alone, ahead of the others.
- Grounded in `.artifacts/research/production-readiness-audit.md`, including its second-pass section.
- The redesign working tree is committed as this feature's first slice, so the authorization fixes land on a reviewable base.
- Two open questions were put to the user and answered: the administrative health endpoint is administrator-only, and the user directory keeps email addresses.
- Scope: 9 tasks across 7 slices, 34 acceptance criteria.
- The second evidence pass added slice S-7, "A teacher's reach does not extend past their own cohorts": a teacher can write a private note about, or target an assignment at, a student outside their cohorts; the cohort's at-risk alerts are readable by the students they name; and the runtime status route needs a session. Its task, T-9, closes the cohort-boundary gaps in the teacher paths.
- The `requireCohortStudents` and `requireCohortStaff` guards are added alongside the existing `requireCohortMember`, not in place of it — the existing guard answers membership, the new ones answer the membership's reach.
