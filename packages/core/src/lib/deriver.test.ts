import type { Expression, Node } from '@typescript/native/ast';
import {
  isClassDeclaration,
  isIdentifier,
  isInterfaceDeclaration,
  isTypeAliasDeclaration,
  isVariableDeclaration,
} from '@typescript/native/ast/is';
import { TemporaryFiles } from '@zukhruf/fs';
import { describe, test } from '@zukhruf/parameterized-test';
import { Command } from '@zukhruf/process';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SchemaObject } from 'openapi3-ts/oas31';

import { toSchema, valueAtPointer } from '@sdk-it/core';
import {
  type ModuleExportResolver,
  TypeDeriver,
} from '@sdk-it/core/deriver.js';
import { openAnalysisProject } from '@sdk-it/core/program.js';

/** The schema of the property that `names` reach below `schema`, one object per name. */
function propertySchema(schema: unknown, ...names: string[]): unknown {
  return valueAtPointer(
    schema,
    names.flatMap((name) => ['properties', name]),
  );
}

/** These tests derive types that import no module, so no export resolves. */
const noModules: ModuleExportResolver = { resolve: () => undefined };

async function createTestProject(
  code: string,
  compilerOptions: Record<string, unknown> = {},
) {
  const directory = await new TemporaryFiles().directory('ts-deriver-test-');
  const testDir = directory.path;
  const filePath = join(testDir, 'main.ts');

  await writeFile(filePath, code);
  await writeFile(
    join(testDir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'esnext',
        module: 'esnext',
        strict: true,
        ...compilerOptions,
      },
      files: ['main.ts'],
    }),
  );

  let project: ReturnType<typeof openAnalysisProject>;
  try {
    project = openAnalysisProject(join(testDir, 'tsconfig.json'));
  } catch (error) {
    await directory.cleanup();
    throw error;
  }
  const sourceFile = project.program.getSourceFile(filePath);

  if (!sourceFile) throw new Error('Could not load source file');

  return {
    checker: project.checker,
    sourceFile,
    cleanup: async () => {
      project[Symbol.dispose]();
      await directory.cleanup();
    },
  };
}

async function deriveTypeFromCode(code: string, targetName: string) {
  const { checker, sourceFile, cleanup } = await createTestProject(code);
  try {
    const deriver = new TypeDeriver(checker, noModules);
    let targetNode: Node | undefined;

    function visit(node: Node) {
      if (
        (isTypeAliasDeclaration(node) ||
          isInterfaceDeclaration(node) ||
          isClassDeclaration(node)) &&
        node.name?.text === targetName
      ) {
        targetNode = node;
      } else {
        node.forEachChild(visit);
      }
    }
    visit(sourceFile);

    if (!targetNode) {
      throw new Error(`Symbol '${targetName}' not found in test code.`);
    }

    const type = checker.getTypeAtLocation(targetNode);
    return deriver.serializeType(type);
  } finally {
    await cleanup();
  }
}

async function deriveExpressionFromCode(
  code: string,
  targetName: string,
  types?: Record<string, SchemaObject>,
  compilerOptions?: Record<string, unknown>,
) {
  const { checker, sourceFile, cleanup } = await createTestProject(
    code,
    compilerOptions,
  );
  try {
    const deriver = new TypeDeriver(checker, noModules, types);
    let targetNode: Expression | undefined;

    function visit(node: Node) {
      if (
        isVariableDeclaration(node) &&
        isIdentifier(node.name) &&
        node.name.text === targetName &&
        node.initializer
      ) {
        targetNode = node.initializer;
      } else {
        node.forEachChild(visit);
      }
    }
    visit(sourceFile);

    if (!targetNode) {
      throw new Error(
        `Initializer for '${targetName}' not found in test code.`,
      );
    }

    return deriver.serializeNode(targetNode);
  } finally {
    await cleanup();
  }
}

describe('Type Derivation', () => {
  describe('Primitives & Literals', () => {
    test('identifies basic primitives', async () => {
      const code = `
        export type A = string;
        export type B = number;
        export type C = boolean;
      `;

      const resA = await deriveTypeFromCode(code, 'A');
      assert.deepStrictEqual(resA, {
        optional: false,
        types: ['string'],
      });

      const resB = await deriveTypeFromCode(code, 'B');
      assert.deepStrictEqual(resB, {
        optional: false,
        types: ['number'],
      });

      const resC = await deriveTypeFromCode(code, 'C');
      assert.deepStrictEqual(resC, {
        optional: false,
        types: ['boolean'],
      });
    });

    test('identifies literal values', async () => {
      const result = await deriveTypeFromCode(
        `export type Status = 200;`,
        'Status',
      );
      assert.deepStrictEqual(result, {
        optional: false,
        kind: 'literal',
        value: 200,
        types: ['number'],
      });
    });

    test('identifies string literal', async () => {
      const result = await deriveTypeFromCode(
        `export type Greeting = "hello";`,
        'Greeting',
      );
      assert.deepStrictEqual(result, {
        optional: false,
        kind: 'literal',
        value: 'hello',
        types: ['string'],
      });
    });

    test('identifies true literal', async () => {
      const result = await deriveTypeFromCode(
        `export type AlwaysTrue = true;`,
        'AlwaysTrue',
      );
      assert.deepStrictEqual(result, {
        optional: false,
        kind: 'literal',
        value: true,
        types: ['boolean'],
      });
    });

    test('identifies false literal', async () => {
      const result = await deriveTypeFromCode(
        `export type AlwaysFalse = false;`,
        'AlwaysFalse',
      );
      assert.deepStrictEqual(result, {
        optional: false,
        kind: 'literal',
        value: false,
        types: ['boolean'],
      });
    });
    test('identifies template literal', async () => {
      const result = await deriveTypeFromCode(
        'export type Route = `/${string}`;',
        'Route',
      );
      assert.deepStrictEqual(result, {
        optional: false,
        types: ['string'],
      });
    });

    test('identifies null type', async () => {
      const result = await deriveTypeFromCode(
        `export type Nothing = null;`,
        'Nothing',
      );
      assert.deepStrictEqual(result, {
        optional: false,
        types: ['null'],
      });
    });

    test('identifies any type', async () => {
      const result = await deriveTypeFromCode(
        `export type Anything = any;`,
        'Anything',
      );
      assert.deepStrictEqual(result, {
        optional: false,
        types: [],
      });
    });

    test('emits an impossible schema for never', async () => {
      const result = toSchema(
        await deriveTypeFromCode(
          `export type Impossible = never;`,
          'Impossible',
        ),
      );
      assert.deepStrictEqual(result, { not: {} });
    });

    test('emits impossible array items for never arrays', async () => {
      const result = toSchema(
        await deriveTypeFromCode(
          `export type ImpossibleList = never[];`,
          'ImpossibleList',
        ),
      );
      assert.deepStrictEqual(result, {
        type: 'array',
        items: { not: {} },
      });
    });

    test('identifies unknown type', async () => {
      const result = await deriveTypeFromCode(
        `export type Mystery = unknown;`,
        'Mystery',
      );
      assert.deepStrictEqual(result, {
        optional: false,
        types: [],
      });
    });
  });

  describe('Complex Objects & Interfaces', () => {
    void test.todo('derives interface with nested properties');
    void test.todo('handles inheritance');
    void test.todo('derives class with properties');
    void test.todo('derives object literal type');
  });

  describe('Collections', () => {
    void test.todo('handles arrays of primitives');
    test('derives arrays of object literals from the item type, not the first element', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            export const indicators = [
              { id: 1, description: 'first' },
              { id: 2, description: 'second' },
            ];
          `,
          'indicators',
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            description: { type: 'string' },
            id: { type: 'number' },
          },
          required: ['description', 'id'],
          additionalProperties: false,
        },
      });
    });

    test('widens const-asserted arrays after filter and map', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            const indicators = [
              { id: 1, description: 'first' },
              { id: 2, description: 'second' },
            ] as const;
            export const active = indicators.filter((indicator) => indicator.id > 1);
          `,
          'active',
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            description: { type: 'string' },
            id: { type: 'number' },
          },
          required: ['description', 'id'],
          additionalProperties: false,
        },
      });
    });

    test('keeps declared literal unions read into array items', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            interface User { id: string; role: 'admin' | 'member'; }
            declare const users: User[];
            export const payload = users.map((user) => ({ id: user.id, role: user.role }));
          `,
          'payload',
        ),
      );

      assert.deepStrictEqual(propertySchema(result.items, 'role'), {
        anyOf: [
          { enum: ['admin'], type: 'string' },
          { enum: ['member'], type: 'string' },
        ],
      });
    });

    test('keeps property-level const assertions inside array items as literals', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            export const templates = [
              { id: 'support', source: 'prebuilt' as const },
              { id: 'sales', source: 'marketplace' as const },
            ];
          `,
          'templates',
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'array',
        items: {
          anyOf: [
            {
              type: 'object',
              properties: {
                id: { type: 'string' },
                source: { type: 'string', enum: ['prebuilt'] },
              },
              required: ['id', 'source'],
              additionalProperties: false,
            },
            {
              type: 'object',
              properties: {
                id: { type: 'string' },
                source: { type: 'string', enum: ['marketplace'] },
              },
              required: ['id', 'source'],
              additionalProperties: false,
            },
          ],
        },
      });
    });

    test('keeps property-level const assertions through map, spread and rest', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            const prebuilt = [{ id: 'support', agents: ['a'] }];
            declare const published: { id: string; agents: string[] }[];
            const templates = [
              ...prebuilt.map((template) => ({
                ...template,
                source: 'prebuilt' as const,
              })),
              ...published.map(({ id, agents }) => ({
                id,
                agents,
                source: 'marketplace' as const,
              })),
            ];
            export const payload = templates.map(({ agents, ...template }) => ({
              ...template,
              agentCount: agents.length,
            }));
          `,
          'payload',
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'array',
        items: {
          anyOf: [
            {
              type: 'object',
              properties: {
                agentCount: { type: 'number' },
                id: { type: 'string' },
                source: { type: 'string', enum: ['prebuilt'] },
              },
              required: ['agentCount', 'id', 'source'],
              additionalProperties: false,
            },
            {
              type: 'object',
              properties: {
                agentCount: { type: 'number' },
                id: { type: 'string' },
                source: { type: 'string', enum: ['marketplace'] },
              },
              required: ['agentCount', 'id', 'source'],
              additionalProperties: false,
            },
          ],
        },
      });
    });

    void test.todo('handles tuples');

    test('widens const-asserted array values to their item type', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            export const indicators = [
              { id: 1, description: 'first' },
              { id: 2, description: 'second' },
            ] as const;
          `,
          'indicators',
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            description: { type: 'string' },
            id: { type: 'number' },
          },
          required: ['description', 'id'],
          additionalProperties: false,
        },
      });
    });

    test('infers nested const-asserted arrays as matrices', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            export const matrix = [
              [1, 2],
              [3, 4],
            ] as const;
          `,
          'matrix',
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'array',
        items: {
          type: 'array',
          items: { type: 'number' },
        },
      });
    });

    test('handles Record type', async () => {
      const result = await deriveTypeFromCode(
        `export type Payload = Record<string, unknown>;`,
        'Payload',
      );
      assert.deepStrictEqual(result, {
        kind: 'record',
        optional: false,
        types: [
          {
            optional: false,
            types: [],
          },
        ],
      });
    });
  });

  describe('Unions & Intersections', () => {
    void test.todo('collapses unions correctly');
    void test.todo('handles optional via union with undefined');
    void test.todo('handles intersection types');
    void test.todo('handles discriminated unions');

    // TS subsumes the literals into `string` here. See sibling test
    // "union of (string & {}) and string literals preserves literals" for the
    // workaround that prevents collapse.
    test('union of string and string literals', async () => {
      const code = `
        export type EmployeePosition =
          | string
          | 'Director'
          | 'Associate Director'
          | 'Project Leader'
          | 'Delivery Leader'
          | 'Associate'
          | 'Analyst'
          | 'Unknown';
      `;
      const result = await deriveTypeFromCode(code, 'EmployeePosition');
      assert.deepStrictEqual(result, {
        optional: false,
        types: ['string'],
      });
    });

    test('union of (string & {}) and string literals preserves literals', async () => {
      const code = `
        export type EmployeePosition =
          | (string & {})
          | 'Director'
          | 'Associate Director'
          | 'Project Leader'
          | 'Delivery Leader'
          | 'Associate'
          | 'Analyst'
          | 'Unknown';
      `;
      const result = await deriveTypeFromCode(code, 'EmployeePosition');
      const literal = (value: string) => ({
        optional: false,
        kind: 'literal',
        value,
        types: ['string'],
      });
      // The `& {}` member derives as an empty object; `paths.ts:toSchema`
      // drops it when emitting OpenAPI, since it adds no constraint.
      // Member order is TypeScript 7's stable type ordering: string literals
      // alphabetically, the intersection last.
      assert.deepStrictEqual(result, {
        optional: false,
        kind: 'union',
        types: [
          literal('Analyst'),
          literal('Associate'),
          literal('Associate Director'),
          literal('Delivery Leader'),
          literal('Director'),
          literal('Project Leader'),
          literal('Unknown'),
          {
            optional: false,
            kind: 'intersection',
            types: [
              { optional: false, types: ['string'] },
              {
                kind: 'object',
                optional: false,
                types: [{}],
              },
            ],
          },
        ],
      });
    });
  });

  describe('AST Node Serialization', () => {
    void test.todo('handles typeof expressions');
    void test.todo('handles const assertions');

    test('derives satisfies expressions from the annotation', async () => {
      const code = `
        export interface ChatShare { id: string; token: string; }
        export const empty = [] satisfies ChatShare[];
      `;

      const result = toSchema(
        await deriveExpressionFromCode(code, 'empty', {
          ChatShare: { $ref: '#/components/schemas/ChatShare' },
        }),
      );

      assert.deepStrictEqual(result, {
        type: 'array',
        items: { $ref: '#/components/schemas/ChatShare' },
      });
    });

    test('derives satisfies expressions used as object literal properties', async () => {
      // The object literal branch read property initializers as
      // `serializeType(getTypeAtLocation(init))`, which bypasses the satisfies
      // handling below and yields `never[]`. That is the shape endpoints
      // actually return -- `c.json({ messages: [] satisfies UIMessage[] })` --
      // so the mapped name never reached typesMap and the property emitted a
      // nested `{type:'any'}` array instead.
      const code = `
        export interface UIMessage { id: string; parts: UIMessage[]; }
        export const payload = { messages: [] satisfies UIMessage[] };
      `;

      const result = toSchema(
        await deriveExpressionFromCode(code, 'payload', {
          UIMessage: { $ref: '#/components/schemas/JsonObject' },
        }),
      );

      assert.deepStrictEqual(propertySchema(result, 'messages'), {
        type: 'array',
        items: { $ref: '#/components/schemas/JsonObject' },
      });
    });

    test('preserves literal response properties checked with satisfies', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `export const payload = { status: 'ok' satisfies string };`,
          'payload',
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'object',
        properties: {
          status: { enum: ['ok'], type: 'string' },
        },
        required: ['status'],
        additionalProperties: false,
      });
    });

    test('keeps the properties of an object literal that are named as the keys of a derived type', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `export const payload = { kind: 'date' as string, optional: true as boolean, types: { types: 1 as number } };`,
          'payload',
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'object',
        properties: {
          kind: { type: 'string' },
          optional: { type: 'boolean' },
          types: {
            type: 'object',
            properties: { types: { type: 'number' } },
            required: ['types'],
            additionalProperties: false,
          },
        },
        required: ['kind', 'optional', 'types'],
        additionalProperties: false,
      });
    });

    test('recovers empty-array satisfies annotations without transient warnings', async (t) => {
      await using app = await new TemporaryFiles().directory(
        'ts-deriver-warnings-',
        {
          files: {
            'main.ts': `
              export interface UIMessage { id: string; }
              export const payload = {
                messages: [] satisfies UIMessage[],
              };
            `,
            'tsconfig.json': JSON.stringify({
              compilerOptions: {
                target: 'esnext',
                module: 'esnext',
                strict: true,
                strictNullChecks: false,
              },
              files: ['main.ts'],
            }),
          },
        },
      );
      // A process of its own, so its stderr holds the warnings of this derivation alone.
      const script = `
        import { toSchema } from '@sdk-it/core';
        import { TypeDeriver } from '@sdk-it/core/deriver.js';
        import { openAnalysisProject } from '@sdk-it/core/program.js';
        const [tsconfig, main] = process.argv.slice(1);
        using project = openAnalysisProject(tsconfig);
        const payload = project.program.getSourceFile(main).statements.at(-1);
        const deriver = new TypeDeriver(
          project.checker,
          { resolve: () => undefined },
          { UIMessage: { $ref: '#/components/schemas/JsonObject' } },
        );
        const [{ initializer }] = payload.declarationList.declarations;
        console.log(JSON.stringify(toSchema(deriver.serializeNode(initializer))));
      `;

      const { exitCode, stdout, stderr } = await new Command(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          script,
          join(app.path, 'tsconfig.json'),
          join(app.path, 'main.ts'),
        ],
        { env: process.env, clock: globalThis, cwd: import.meta.dirname },
      ).run({ signal: t.signal });

      assert.equal(exitCode, 0, stderr);
      assert.deepStrictEqual(propertySchema(JSON.parse(stdout), 'messages'), {
        type: 'array',
        items: { $ref: '#/components/schemas/JsonObject' },
      });
      assert.equal(stderr, '');
    });

    void test.each(['messages', 'alias', '[...messages]'], (response) =>
      test(`recovers empty-array satisfies annotations through identifier responses (${response})`, async () => {
        const result = toSchema(
          await deriveExpressionFromCode(
            `
              export interface UIMessage { id: string; }
              const messages = [] satisfies UIMessage[];
              const alias = messages;
              export const payload = ${response};
            `,
            'payload',
            { UIMessage: { $ref: '#/components/schemas/JsonObject' } },
          ),
        );

        assert.deepStrictEqual(result, {
          type: 'array',
          items: { $ref: '#/components/schemas/JsonObject' },
        });
      }),
    );

    test('keeps the inferred empty-array type for non-array satisfies targets', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `export const payload = [] satisfies unknown;`,
          'payload',
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'array',
        items: { not: {} },
      });
    });

    test('recovers satisfies annotations in nested response properties', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            export interface UIMessage { id: string; }
            export const payload = {
              data: { messages: [] satisfies UIMessage[] },
            };
          `,
          'payload',
          { UIMessage: { $ref: '#/components/schemas/JsonObject' } },
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'object',
        properties: {
          data: {
            type: 'object',
            properties: {
              messages: {
                type: 'array',
                items: { $ref: '#/components/schemas/JsonObject' },
              },
            },
            required: ['messages'],
            additionalProperties: false,
          },
        },
        required: ['data'],
        additionalProperties: false,
      });
    });

    test('recovers satisfies annotations from shorthand response properties', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            export interface UIMessage { id: string; }
            const messages = [] satisfies UIMessage[];
            export const payload = { messages };
          `,
          'payload',
          { UIMessage: { $ref: '#/components/schemas/JsonObject' } },
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'object',
        properties: {
          messages: {
            type: 'array',
            items: { $ref: '#/components/schemas/JsonObject' },
          },
        },
        required: ['messages'],
        additionalProperties: false,
      });
    });

    test('recovers shorthand satisfies annotations inside nested objects', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            export interface UIMessage { id: string; }
            const messages = [] satisfies UIMessage[];
            export const payload = { data: { messages } };
          `,
          'payload',
          { UIMessage: { $ref: '#/components/schemas/JsonObject' } },
        ),
      );

      assert.deepStrictEqual(propertySchema(result, 'data', 'messages'), {
        type: 'array',
        items: { $ref: '#/components/schemas/JsonObject' },
      });
    });

    test('keeps explicit types for shorthand empty arrays', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            export interface UIMessage { id: string; }
            const messages: UIMessage[] = [];
            export const payload = { messages };
          `,
          'payload',
          { UIMessage: { $ref: '#/components/schemas/JsonObject' } },
        ),
      );

      assert.deepStrictEqual(propertySchema(result, 'messages'), {
        type: 'array',
        items: { $ref: '#/components/schemas/JsonObject' },
      });
    });

    test('uses the current type of mutable shorthand variables', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            let status = 'ok';
            status = 'error';
            export const payload = { status };
          `,
          'payload',
        ),
      );

      assert.deepStrictEqual(propertySchema(result, 'status'), {
        type: 'string',
      });
    });

    test('uses the current type of mutable shorthand satisfies variables', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            let status = 'ok' satisfies string;
            status = 'error';
            export const payload = { status };
          `,
          'payload',
        ),
      );

      assert.deepStrictEqual(propertySchema(result, 'status'), {
        type: 'string',
      });
    });

    test('keeps explicit types on shorthand satisfies variables', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            const status: string = 'ok' satisfies string;
            export const payload = { status };
          `,
          'payload',
        ),
      );

      assert.deepStrictEqual(propertySchema(result, 'status'), {
        type: 'string',
      });
    });

    test('derives satisfies expressions through parentheses', async () => {
      const code = `
        export interface ChatShare { id: string; token: string; }
        export const payload = { shares: ([] satisfies ChatShare[]) };
      `;

      const result = toSchema(
        await deriveExpressionFromCode(code, 'payload', {
          ChatShare: { $ref: '#/components/schemas/ChatShare' },
        }),
      );

      assert.deepStrictEqual(propertySchema(result, 'shares'), {
        type: 'array',
        items: { $ref: '#/components/schemas/ChatShare' },
      });
    });

    test('derives parenthesized satisfies expressions returned directly', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            export interface ChatShare { id: string; token: string; }
            export const payload = ([] satisfies ChatShare[]);
          `,
          'payload',
          { ChatShare: { $ref: '#/components/schemas/ChatShare' } },
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'array',
        items: { $ref: '#/components/schemas/ChatShare' },
      });
    });

    test('keeps the narrowed type when satisfies has a real operand', async () => {
      const code = `
        export interface Flags { enabled: boolean; }
        export const flags = { enabled: true } satisfies Flags;
      `;

      const result = toSchema(await deriveExpressionFromCode(code, 'flags'));

      assert.deepStrictEqual(result, {
        type: 'object',
        properties: {
          enabled: { enum: [true], type: 'boolean' },
        },
        required: ['enabled'],
        additionalProperties: false,
      });
    });

    test('requires a property whose returned object has a field named optional', async () => {
      const result = toSchema(
        await deriveExpressionFromCode(
          `
            function flags() {
              return { optional: 'x' };
            }
            export const payload = { user: flags() };
          `,
          'payload',
        ),
      );

      assert.deepStrictEqual(result, {
        type: 'object',
        properties: {
          user: {
            type: 'object',
            properties: { optional: { type: 'string', enum: ['x'] } },
            required: ['optional'],
            additionalProperties: false,
          },
        },
        required: ['user'],
        additionalProperties: false,
      });
    });

    test('emits component references for recursive message parts', async () => {
      const { checker, sourceFile, cleanup } = await createTestProject(`
        type UIMessagePart<D, T> =
          | { type: 'text'; text: string }
          | { type: 'step'; parts: UIMessagePart<D, T>[] };
      `);

      try {
        const declaration = sourceFile.statements.find(isTypeAliasDeclaration);
        assert.ok(declaration);

        const deriver = new TypeDeriver(checker, noModules, {});
        deriver.serializeType(checker.getTypeAtLocation(declaration));
        const messagePart = toSchema(deriver.collector.UIMessagePart);
        assert.deepStrictEqual(
          propertySchema(messagePart.anyOf?.[1], 'parts'),
          {
            type: 'array',
            items: { $ref: '#/components/schemas/UIMessagePart' },
          },
        );
      } finally {
        await cleanup();
      }
    });

    test('collects each instantiation of a recursive generic alias as its own component', async () => {
      const { checker, sourceFile, cleanup } = await createTestProject(`
        type Tree<T> = { value: T; children: Tree<T>[] };
        type Forest = { a: Tree<'x'>; b: Tree<'y'> };
      `);

      try {
        const declaration = sourceFile.statements
          .filter(isTypeAliasDeclaration)
          .find(({ name }) => name.text === 'Forest');
        assert.ok(declaration);

        const deriver = new TypeDeriver(checker, noModules, {});
        deriver.serializeType(checker.getTypeAtLocation(declaration));
        assert.deepStrictEqual(
          {
            x: propertySchema(toSchema(deriver.collector.Tree_x), 'value'),
            y: propertySchema(toSchema(deriver.collector.Tree_y), 'value'),
          },
          {
            x: { type: 'string', enum: ['x'] },
            y: { type: 'string', enum: ['y'] },
          },
        );
      } finally {
        await cleanup();
      }
    });
  });
});
