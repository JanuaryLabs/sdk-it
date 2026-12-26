# Code copied from @sdk-it/runtime

`@sdk-it/testing` declares by hand the part of a generated client that a test uses. It cannot import the types: the devDependencies and the tsconfig of `@sdk-it/runtime` reference `@sdk-it/testing`, so the import would be a build cycle. A change of the runtime's client surface is made in both, and the commit names both files (backlog #11081).

## The client and its status errors

| `packages/runtime/src/http`                                    | `packages/testing/src/generated-module.ts`                                                         |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `Client` in `client.ts`                                        | `GeneratedClient`: only `request`, `prepare` and `setOptions`                                      |
| `endpoint`, a key of the SDK's routes                          | `string`                                                                                           |
| `input`, what the schema of the route takes                    | `unknown`                                                                                          |
| the result, inferred from the route                            | `unknown`                                                                                          |
| `RequestOptions` in `client.ts`, `HeadersInit` in `request.ts` | `RequestOptions`, the same type, with the headers written in place                                 |
| the options of `setOptions`, `Partial<ClientSettings>`         | `object`                                                                                           |
| `RequestConfig` in `request.ts`, with the `parse` of `prepare` | `PreparedRequest`                                                                                  |
| `APIError` in `response.ts`                                    | `StatusError`, with `data` as `unknown`, and `StatusErrorClass`, whose constructor takes `never[]` |

The copy is looser because a test loads the SDK at run time, so its routes are not known to the compiler. The client validates the input and the settings itself.

## The test that holds them together

"a generated client and its status errors have the types this package declares" in `packages/typescript/src/testing/generated-module.test.ts` type-checks a generated SDK, which embeds the runtime, against the declared types. It fails when the runtime:

- renames `setOptions`;
- gives `endpoint` another type than a string;
- gives the `options` of `request` another type, or requires them;
- takes fewer or more kinds of `headers`.

It does not see a narrower `input`, such as `string`. The real `input` is always narrower than `unknown`, and TypeScript lets a method's parameter be narrower than the declared one. For the same reason the test compares the options in both directions, and does not only assign the client.
