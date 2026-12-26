# Code copied from @sdk-it/core

The Rule of Three counts places, not packages. Code that a second place needs is copied, and it is extracted only when a third place needs it. Until then, every fix to one copy is made in the other, and the commit names both files. Backlog #7373 waits for the third place.

## The bounded name

A name that a file system or a reader sees is bounded: past 64 characters it is cut at a word and ends with 8 hex characters of sha256 of the full text, so it stays stable and distinct.

| `packages/core/src/lib/deriver.ts`                                             | `packages/typescript/src/lib/module-file.ts`                                                                                                           |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `maxComponentNameLength`, the name of a generic instantiation                  | `maxFileNameLength`, the file name of a generated module (#5229)                                                                                       |
| cuts at `_`, since the name is a TypeScript identifier                         | cuts at `-`, since the name is a kebab-case file name                                                                                                  |
| hashes the instantiation's full spelling                                       | hashes the component key before kebab-casing                                                                                                           |
| writes `_` for a character an identifier cannot hold, and hashes no short name | writes `-` for a character an import path or a file system cannot hold, and then hashes a short name too, so `it's` and `it-s` keep two files (#11148) |
| has no reserved name                                                           | adds `-` to a reserved name: `index`, the barrel of a folder, and the device names of Windows, such as `con` (#11148)                                  |
