# Code copied from @sdk-it/generic

The Rule of Three counts places, not packages. Code that a second place needs is copied, and it is extracted only when a third place needs it. Until then, every fix to one copy is made in the other, and the commit names both files. Backlog #7424 waits for the third place.

## A function's returned values

A function returns the expression of each return statement outside its nested functions and classes, and a concise arrow returns its body.

| `packages/generic/src/lib/generic.ts`                                 | `packages/core/src/lib/deriver.ts`                                |
| --------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `returnTokens`' visitor, the tokens that become a handler's responses | `returnedExpressions`, the values a followed call returns (#5203) |
| also reads throws and follows called functions to a depth of 5        | reads one body; the deriver follows calls through `serializeNode` |
| a bare `return` adds nothing                                          | a bare `return` gives undefined, so the call is read by its type  |
