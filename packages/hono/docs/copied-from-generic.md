# Code copied from @sdk-it/generic

The Rule of Three counts places, not packages. Code that a second place needs is copied, and it is extracted only when a third place needs it. Until then, every fix to one copy is made in the other, and the commit names both files. Backlog #9078 extracts it at a third place. @sdk-it/generic depends on this package, so this package cannot import the original.

## The package that declares a file

The name in the nearest package.json above a file that has a `name`. A package's dist folders can hold a package.json with no `name` (`{ "type": "module" }`), so the search goes on past it.

| `packages/generic/src/lib/generic.ts`                               | `packages/hono/src/lib/http-exception-members.ts`                            |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `packageOf`, so `callsHonoMethod` knows a method that hono declares | `packageOf`, so `isHTTPException` knows the HTTPException that hono declares |
| copied without a change                                             | copied without a change                                                      |
