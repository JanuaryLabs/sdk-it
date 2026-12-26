#!/usr/bin/env node
// Build proves each pushed commit in its own snapshot, never the working tree,
// and api-report refuses a public API its committed report does not match.
// Tests run in CI only (Ezz, 2026-12-18: follow zukhruf). apiref builds only
// with VITE_SPEC; its build runs in packages/apiref, so the CI spec is read
// from the snapshot.
import {
  Build,
  MergeUpstream,
  NewestRelease,
  prePush,
} from '@zukhruf/git-hooks';

await prePush([
  new MergeUpstream(),
  new NewestRelease({ scopes: ['@zukhruf'] }),
  new Build({
    targets: ['lint', 'typecheck', 'build', 'api-report'],
    env: { VITE_SPEC: './openapi.ci.json' },
  }),
]);
