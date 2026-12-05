## Progress

- **Feature:** f2-security-hardening
- **Phase:** implement
- **Next:** T-1 … T-9 all done; the feature is complete
- **Blockers:** none

## Notes

- Second of four features from the production-readiness split; ships after F1, which closes the authorization gaps.
- Grounded in `.artifacts/research/production-readiness-audit.md`, including its second-pass section, and in a fresh evidence pass over the server, the client, and the deployment files.
- Two open questions were put to the user and answered: the private-address blocklist is unconditional, and a rate-limit refusal survives a sign-out.
- Scope: 9 tasks across 7 slices, 36 acceptance criteria.
- The second evidence pass added slice S-7, "An exported spreadsheet cannot execute what it carries": a value a user wrote can begin with a formula character, and the exported cell is read as text rather than executed. Its task, T-9, extends the existing cell-escaping function rather than adding a second escaping path.
- Known remaining item, deliberately out of scope: the YouTube ingestion route stores the submitted URL without validating its host, and the client renders that value as an embedded frame's source.
- Depends on F1's rate-limit keying being able to trust the resolved caller.
- **All 9 tasks are implemented and committed.** The suite went from 589 to 684 tests. The commit for each task is recorded in `.artifacts/specs/production-readiness/IMPLEMENTATION.md`, along with the mutation checks for every fix and the ten cases where a mutation check caught a test that could not detect its own defect.
- The last three tasks each found tests that could not detect their defect: T-7's `nosniff` assertion was measuring the global helmet header rather than the route's own; T-8's guard tests called the guard instead of starting the server; T-9's export assertions used the implementation's own predicate to decide whether the output was safe.
