## Progress

- **Feature:** production-readiness
- **Phase:** specify
- **Next:** F1 — authorization & data-isolation fixes (implement)
- **Blockers:** none

## Notes

- The work is split into four separately-shippable features, confirmed by the user:
  - F1 authorization & data-isolation fixes (P0, ships first and alone)
  - F2 security hardening & abuse controls (P1)
  - F3 reliability, observability, deployment (P1)
  - F4 frontend correctness, accessibility & performance (P2)
- The consolidated plan is `PLAN.md` in this directory: 44 tasks, 31 slices, 157 acceptance criteria.
- The uncommitted working tree (156 changed files, 46 untracked paths, 13,416 insertions) is resolved into logical commits as the first task of F1, confirmed by the user.
- Deployment targets Docker Compose, confirmed by the user.
- Grounding evidence: `.artifacts/research/production-readiness-audit.md`, including its second-pass section.
- Each feature gets its own spec directory; this directory is the parent and holds the split and the plan.
- All four features have a spec, a design, and a task list, each passing the artifact linter. All four are at phase `implement`.
- The features ship in the order F1 → F2 → F3 → F4. F1 alone fixes the privilege escalation, the unguarded administrative endpoints, the cross-user conversation and retrieval access, and the cohort-boundary gaps in the teacher paths.
- A second evidence pass over the server and client verified fifteen further defects and rejected three reported ones. The rejected items are the mobile layout regression (already fixed at `client/src/styles/global.css:5438`), the accent token's contrast (it passes; the amber chip tokens are the failing ones), and the SSE payload interpolation (the stream writes structured objects).
