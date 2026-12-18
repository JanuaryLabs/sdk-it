#!/usr/bin/env node
import {
  ConsumerItems,
  FixTest,
  NoAttributionTrailer,
  NxReleaseScope,
  ReleaseType,
  commitMsg,
} from '@zukhruf/git-hooks';

await commitMsg([
  new NxReleaseScope(),
  new NoAttributionTrailer(),
  new ReleaseType(),
  new FixTest(),
  new ConsumerItems(),
]);
