## Progress

- **Feature:** f3-reliability-observability-deployment
- **Phase:** implement
- **Next:** T-1
- **Blockers:** none

## Notes

- Third of four features from the production-readiness split; ships after F1 and F2, before the frontend feature.
- Grounded in `.artifacts/research/production-readiness-audit.md`, including its second-pass section, and in a fresh evidence pass over the server, the deployment files, and the migration runner.
- Three open questions were put to the user and answered: the migration command fails with a non-zero exit when the database is unreachable, Ollama runs as a separate service rather than inside the application container, and backups cover the database only.
- Scope: 13 tasks across 9 slices, 42 acceptance criteria.
- The second evidence pass added slice S-9, "The server's own bookkeeping does not consume its resources": the dependency probe releases its connection when the check fails, an unauthenticated request is answered as unauthorized rather than as a server error, the readiness probe answers a failing status code when a dependency is down, an unmatched path is answered as not found, the originating address is recorded behind a proxy, an unhandled rejection drains and exits, each migration is applied exactly once, and a failing migration leaves no partial schema behind.
- The migration fix is worth noting in the spec's own terms: `BEGIN` inside an open transaction is a no-op warning, but `COMMIT` actually commits it, so the runner's own transaction and a migration file's own transaction do not compose. The runner owns the transaction.
- Two defects from the second pass were rejected after verification against the source, and are recorded under the audit's *Rejected findings*: the SSE payload interpolation (the stream writes structured objects) and the accent token's contrast.
