import { pascalcase } from '@sdk-it/core';
import { sanitizeTag } from '@sdk-it/spec';

import { clientExports, clientRequestTypeExports } from './client.ts';
import { runtimeRootExports } from './root-exports.ts';
import { securityTypeExports } from './security.ts';

export type ModelNamer = (schemaName: string) => string;

/**
 * The TypeScript identifier `schemaName` gives: PascalCase, with a leading `_`
 * when it starts with a digit (the component key `2fa`).
 */
function modelIdentifier(schemaName: string) {
  const identifier = pascalcase(sanitizeTag(schemaName)).replaceAll(/\W/g, '');
  if (identifier === '') {
    throw new TypeError(
      `The schema ${JSON.stringify(schemaName)} of components.schemas has no letter, digit or underscore (A-Z, a-z, 0-9, _) to name its TypeScript type with; rename it in the spec`,
    );
  }
  return /^\d/.test(identifier) ? `_${identifier}` : identifier;
}

/**
 * Names model types so that none shadows a runtime or client export of the SDK
 * root (a trailing `_` is appended), and no two schemas share one.
 */
export function createModelNamer(clientName: string): ModelNamer {
  const reserved = new Set([
    ...runtimeRootExports.map(({ name }) => name),
    ...securityTypeExports,
    ...clientRequestTypeExports,
    ...clientExports(clientName),
  ]);
  const owners = new Map<string, string>();
  return (schemaName) => {
    const base = modelIdentifier(schemaName);
    const name = reserved.has(base) ? `${base}_` : base;
    const owner = owners.getOrInsert(name, schemaName);
    if (owner !== schemaName) {
      throw new TypeError(
        `Schemas "${owner}" and "${schemaName}" both become the TypeScript type ${name}; rename one of them in the spec`,
      );
    }
    return name;
  };
}
