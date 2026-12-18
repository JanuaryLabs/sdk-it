# It is a global sync generator, so no task waits for an analysis

Status: accepted (user, 2026-11-22, #5158), amended 2026-12-18 (see Amendment)

## Context

Nx 24 runs a target's `syncGenerators` before that target on every `nx run` (outside CI), and runs `sync.globalGenerators` only in `nx sync` and `nx sync:check` (`nx/dist/src/tasks-runner/run-command.js:461-465`, `command-line/sync/sync.js:16,26`). Deriving a document costs a backend analysis: meddit's (19 paths, 120 source files) takes 0.56-0.76 s per `generateDocument`, about 2 s in a fresh process (measured 2026-11-22). Before tasks, outside CI, Nx runs each task's `syncGenerators`, and without a TTY (an agent shell, a GUI git client) an out-of-sync result prints "The workspace is out of sync" and stops the tasks (`run-command.js:459-500`). A derived document goes stale on every backend route edit, so a per-target registration would stop every non-interactive `nx run` after such an edit until someone runs `nx sync`. The readers already derive the document in memory, so no task needs the committed file to be fresh, only to exist.

## Decision

The workspace registers `@sdk-it/nx:openapi-sync` in `sync.globalGenerators`, not in any target's `syncGenerators`.

## Consequences

- `nx run` never pays for an analysis, and never stops because a document is stale.
- The document is fresh where it matters: at commit (the hook's `nx sync`) and in CI (`nx sync:check`).
- With the Nx daemon on, Nx also runs global generators in the background after each project-graph recompute (`daemon/server/sync-generators.js:69-117`, registered at `daemon/server/server.js:477`). Every save runs one: in a one-route workspace, 85-94 ms per save after a first run of 253 ms, with the daemon's memory flat (214 to 227 MB over three saves; measured 2026-11-22 on Nx 24.0.3). On meddit's backend that is one 0.56-0.76 s analysis per save. The run writes nothing (the daemon keeps its changes in memory until `nx sync` asks for them) and blocks no command. The commit hook (`NX_DAEMON=false`) and CI (no daemon) always derive afresh. So the generator keeps no memo. A memo keyed by the files an analysis read would miss a change outside them, such as a dependency in `node_modules`, and answer "fresh" for a stale document.

## Amendment (2026-12-18)

The generator now keeps each derived document's analysis open between runs: one TypeScript 7.1 API process and snapshot per backend tsconfig (`AnalysisSources` in `@sdk-it/core`), in module state, which the daemon keeps because it loads the generator once. Before each analysis the snapshot is updated with `fileNotifications: { invalidateAll: true }` and `ensurePrograms: true`. `invalidateAll` drops every cached file read and module resolution, so the next program reads the disk again, node_modules included. A probe proved it for an edited `.d.ts` under node_modules, a changed `types` field, a changed `exports` map and a dependency installed after the snapshot was made (`ts71-snapshot-invalidate.md`, TypeScript 7.1.2, 2026-12-18). Without `ensurePrograms`, the update returns the old program and no error says so; the tests in `packages/openapi/src/analysis-sources.test.ts` and `packages/nx/src/openapi-sync.test.ts` fail when it is dropped. So the objection above holds for a memo keyed by the files an analysis read, not for this snapshot: it keeps no answer, only the parse of files that did not change and a running process. A run closes the process of a document that no tsconfig declares any more; Nx gives a sync generator no close hook, so the rest end with the daemon. The commit hook and CI (`NX_DAEMON=false`) open one process per run, as before.
