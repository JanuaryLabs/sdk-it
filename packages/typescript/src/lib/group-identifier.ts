import { camelcase } from 'stringcase';

import { isEmpty } from '@sdk-it/core';
import {
  type DocumentPlugin,
  type IR,
  forEachOperation,
  iterateOperations,
  sanitizeTag,
} from '@sdk-it/spec';

/** The identifier a group (operation tag) gets in generated code, by the group's name in the IR. */
export type GroupNamer = (group: string) => string;

/**
 * Keeps in `authoredTags` the tag that the document gives each operation, by
 * `GET /pets`: spec replaces it with the name of the operation's group, which
 * lacks the characters that an identifier cannot hold. An operation that the
 * document gives no tag has no entry.
 */
export function recordTags(authoredTags: Map<string, string>): DocumentPlugin {
  return {
    name: 'record-tags',
    process({ spec }) {
      for (const { entry } of iterateOperations(spec)) {
        if (!isEmpty(entry.tag)) {
          authoredTags.set(
            `${entry.method.toUpperCase()} ${entry.path}`,
            entry.tag,
          );
        }
      }
    },
  };
}

/**
 * Names the groups of `spec` so that none shadows a name of `reserved` (a
 * trailing `_` is appended), and no two groups share one. camelcase drops the
 * leading `_` that keeps a digit-leading tag like `_2fa` a valid identifier, so
 * the tag is sanitized again afterwards; sanitizeTag cleans no digit-leading
 * tag, so its other characters are dropped before that. Throws a TypeError
 * that names the operation and its tag in the document when a tag has no
 * character that an identifier can hold, or gives the identifier of another.
 */
export function createGroupNamer(
  spec: IR,
  authoredTags: ReadonlyMap<string, string>,
  reserved: ReadonlySet<string>,
): GroupNamer {
  const identifiers = new Map<string, string>();
  const owners = new Map<string, string>();
  forEachOperation(spec, ({ method, path, tag: group }) => {
    if (identifiers.has(group)) {
      return;
    }
    const endpoint = `${method.toUpperCase()} ${path}`;
    const authored = authoredTags.get(endpoint);
    const tag =
      authored === undefined
        ? `${JSON.stringify(group)} (made from the path of ${endpoint})`
        : `${JSON.stringify(authored)} (${endpoint})`;
    const base = sanitizeTag(camelcase(group).replaceAll(/\W/g, ''));
    if (base === '') {
      throw new TypeError(
        `The operation tag ${tag} has no letter, digit or underscore (A-Z, a-z, 0-9, _) to name its group with; rename the tag in the spec`,
      );
    }
    const identifier = reserved.has(base) ? `${base}_` : base;
    const owner = owners.getOrInsert(identifier, tag);
    if (owner !== tag) {
      throw new TypeError(
        `The operation tags ${owner} and ${tag} both become the identifier ${identifier}; rename one of them in the spec`,
      );
    }
    identifiers.set(group, identifier);
  });
  return (group) => {
    const identifier = identifiers.get(group);
    if (identifier === undefined) {
      throw new Error(`No operation of the IR has the group ${group}`);
    }
    return identifier;
  };
}
