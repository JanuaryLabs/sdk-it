# Code copied from @sdk-it/runtime

The Rule of Three counts places, not packages. Code that a second place needs is copied, and it is extracted only when a third place needs it. Until then, every fix to one copy is made in the other, and the commit names both files. Backlog #3836 waits for the third place.

## The baseUrl a client resolves

`baseUrlSchema` takes a string or a function that gives one, refuses any other value, and resolves a relative URL against the page location, or fails when there is none.

| `packages/runtime/src/http/client.ts`          | `packages/rpc/src/lib/rpc.ts`                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------ |
| `baseUrlSchema`, its type inferred             | `baseUrlSchema`, its type written out, since the exported options use it |
| the check that a value is a function, in place | the same check as `callable`, which the token of the options uses too    |
| the page location check                        | the same bytes                                                           |
