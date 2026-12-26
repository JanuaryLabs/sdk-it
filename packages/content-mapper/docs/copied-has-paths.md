# Code copied between @sdk-it/content-mapper and @sdk-it/nx

The Rule of Three counts places, not packages. Code that a second place needs is copied, and it is extracted only when a third place needs it. Until then, every fix to one copy is made in the other, and the commit names both files. Backlog #11121 waits for the third place.

## A parsed document that has paths

`hasPaths` narrows the `unknown` that `JSON.parse` gives to a value whose `paths` is an object, so a test can read the paths of a derived document.

| `packages/content-mapper/src/derived-documents.test.ts` | `packages/nx/src/openapi-sync.test.ts` |
| ------------------------------------------------------- | -------------------------------------- |
| `hasPaths`                                              | `hasPaths`, the same bytes             |
