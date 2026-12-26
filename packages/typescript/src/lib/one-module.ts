import runtime, { type RuntimeBinding } from 'runtime-module';

import type { SharedZod } from './emitters/zod.ts';
import type { EndpointReferences } from './references.ts';
import { runtimeRootExports } from './root-exports.ts';
import { type EndpointRoute, endpointTable } from './sdk.ts';

/**
 * The names a one-module SDK uses: spec names as declared, and runtime names
 * and globals as marks that `assembleModule` resolves once it knows which spec
 * names take a runtime name or shadow a global; a located name is marked with
 * its location (`@` and the location JSON, then the name). Generated code never
 * contains a NUL character (the literals, the comments and the patterns escape
 * it), so a mark cannot collide.
 */
export const moduleReferences: EndpointReferences = {
  model: (typeName) => typeName,
  input: (_group, schemaName) => schemaName,
  status: (className) => `\0${className}\0`,
  runtime: (name) => `\0${name}\0`,
  global: (name) => `\0globalThis.${name}\0`,
  located: (text, location) => `\0@${JSON.stringify(location)}\0${text}\0`,
};

/**
 * A range of a one-module SDK's text (UTF-16 offsets, `end` exclusive) that
 * names what the OpenAPI document declares at `location` (RFC 6901 reference
 * tokens, unescaped): an endpoint key, a model, create<Name>, the default
 * instance.
 */
export interface ModuleSpan {
  start: number;
  end: number;
  location: readonly string[];
}

export interface ModuleParts {
  /** Shared zod schemas by name, each after the ones it uses. */
  commonZod: Map<string, SharedZod>;
  inputs: { name: string; zod: string }[];
  /** `location` is where the document declares the model, when it does. */
  models: {
    typeName: string;
    doc: string;
    type: string;
    location: readonly string[] | undefined;
  }[];
  /** The routes of the table the client reads as `__routes`. */
  endpoints: EndpointRoute[];
  /** The client declarations over `__routes`. */
  client: string;
  /** The names `client` declares. */
  clientNames: readonly string[];
  /** Runtime functions and types the SDK root exports besides the response and parser ones. */
  runtimeExports: readonly string[];
  runtimeTypeExports: readonly string[];
}

/**
 * The SDK as one module text: the runtime, then the spec's shared schemas,
 * inputs, models, endpoint table and client, each after what it uses.
 * Runtime and spec share one scope, and spec names win: a runtime binding a
 * spec name takes is renamed `__<name>`, and a global a spec name shadows is
 * read as `globalThis.<name>`.
 */
export function assembleModule(parts: ModuleParts): {
  text: string;
  spans: ModuleSpan[];
} {
  const specNames = new Set([
    ...parts.commonZod.keys(),
    ...parts.inputs.map(({ name }) => name),
    ...parts.models.map(({ typeName }) => typeName),
    ...parts.clientNames,
    ...parts.endpoints.map(({ name }) => name),
    '__routes',
  ]);
  const names = runtimeNames(specNames);
  const declaredNames = new Map(
    [...names].flatMap(([binding, name]) =>
      binding.kind === 'declared' ? [[binding.name, name] as const] : [],
    ),
  );
  const finalName = (name: string, global: boolean) => {
    if (global) {
      return specNames.has(name) ? `globalThis.${name}` : name;
    }
    const declared = declaredNames.get(name);
    if (declared === undefined) {
      throw new TypeError(`The runtime declares no ${name}`);
    }
    return declared;
  };

  const values = runtimeRootExports
    .filter(({ type }) => !type)
    .map(({ name }) => name);
  const types = runtimeRootExports
    .filter(({ type }) => type)
    .map(({ name }) => name);
  const pieces = [
    externalImports(names),
    runtimeText(names, specNames),
    ...[...parts.commonZod].flatMap(([name, { zod, types }]) => [
      ...types,
      `const ${name} = ${zod};`,
    ]),
    ...parts.inputs.map(({ name, zod }) => `export const ${name} = ${zod};`),
    ...parts.models.map(
      ({ typeName, doc, type, location }) =>
        `${doc}export type ${location ? moduleReferences.located(typeName, location) : typeName} = ${type};`,
    ),
    endpointTable(parts.endpoints),
    parts.client,
    `export { ${[...values, ...parts.runtimeExports].join(', ')} };`,
    `export type { ${[...types, ...parts.runtimeTypeExports].join(', ')} };`,
  ];

  let text = '';
  const spans: ModuleSpan[] = [];
  for (const [index, piece] of pieces.entries()) {
    if (index > 0) text += '\n';
    let cursor = 0;
    for (const mark of piece.matchAll(marks)) {
      text += piece.slice(cursor, mark.index);
      const [, location, located, global, name] = mark;
      if (location !== undefined && located !== undefined) {
        const start = text.length;
        text += located;
        spans.push({
          start,
          end: text.length,
          location: referenceTokens(location),
        });
      } else if (name !== undefined) {
        text += finalName(name, global !== undefined);
      } else {
        throw new Error(`The mark ${JSON.stringify(mark[0])} names nothing.`);
      }
      cursor = mark.index + mark[0].length;
    }
    text += piece.slice(cursor);
  }
  return { text, spans };
}

/** The location that `moduleReferences.located` wrote into a mark. */
function referenceTokens(json: string): string[] {
  const tokens: unknown = JSON.parse(json);
  if (
    !Array.isArray(tokens) ||
    !tokens.every((token): token is string => typeof token === 'string')
  ) {
    throw new TypeError(`The location ${json} is no list of reference tokens.`);
  }
  return tokens;
}

/** A located name (location JSON, then text) or a runtime name or global mark of `moduleReferences`. */
const marks = /\0@([^\0]*)\0([^\0]*)\0|\0(globalThis\.)?([A-Za-z_$][\w$]*)\0/g;

/**
 * Each runtime binding's name in the module: its own, unless a spec name or a
 * binding placed before it takes that name. Declarations are placed before the
 * names the runtime imports from packages.
 */
function runtimeNames(specNames: ReadonlySet<string>) {
  const ownNames = new Set(runtime.bindings.map(({ name }) => name));
  const taken = new Set(specNames);
  const names = new Map<RuntimeBinding, string>();
  const order = runtime.bindings.toSorted((a, b) => rank(a) - rank(b));
  for (const binding of order) {
    const own = binding.name;
    let name = own;
    while (taken.has(name) || (name !== own && ownNames.has(name))) {
      name = `__${name}`;
    }
    taken.add(name);
    names.set(binding, name);
  }
  return names;
}

function rank(binding: RuntimeBinding) {
  return binding.kind === 'declared' ? 0 : 1;
}

function externalImports(names: ReadonlyMap<RuntimeBinding, string>) {
  return [...names]
    .flatMap(([binding, local]) => {
      if (binding.kind !== 'external') return [];
      const name =
        local === binding.name ? local : `${binding.name} as ${local}`;
      return [`import { ${name} } from '${binding.module}';`];
    })
    .join('\n');
}

/** The runtime source with the renamed bindings and the shadowed globals applied. */
function runtimeText(
  names: ReadonlyMap<RuntimeBinding, string>,
  specNames: ReadonlySet<string>,
) {
  const edits: { at: number; length: number; text: string }[] = [];
  for (const [binding, name] of names) {
    if (name === binding.name) continue;
    const length = binding.name.length;
    for (const at of binding.occurrences)
      edits.push({ at, length, text: name });
    for (const at of binding.shorthands) {
      edits.push({ at, length, text: `${binding.name}: ${name}` });
    }
  }
  for (const global of runtime.globals) {
    if (!specNames.has(global.name)) continue;
    for (const at of global.occurrences) {
      edits.push({ at, length: 0, text: 'globalThis.' });
    }
  }
  edits.sort((a, b) => a.at - b.at);
  let text = '';
  let cursor = 0;
  for (const { at, length, text: replacement } of edits) {
    text += runtime.text.slice(cursor, at) + replacement;
    cursor = at + length;
  }
  return text + runtime.text.slice(cursor);
}
