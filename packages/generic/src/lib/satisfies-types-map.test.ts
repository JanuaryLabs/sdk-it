import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import {
  AnalyzedDocument,
  analysisWorkspace,
  typecheck,
} from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

test('a $ref type mapping applies to UIMessage[] written with satisfies and with an annotation', async (t) => {
  await using dir = await analysisWorkspace('satisfies-types-map-', {
    'route.ts': `import { Hono } from 'hono';
import type { UIMessage } from 'ai';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/**
 * @openapi listSatisfiedMessages
 * @tags chats
 */
app.get('/satisfied', validate(() => ({})), (c) => {
  return c.json({ messages: [] satisfies UIMessage[], usage: null });
});

const emptyMessages: UIMessage[] = [];

/**
 * @openapi listAnnotatedMessages
 * @tags chats
 */
app.get('/annotated', validate(() => ({})), (c) => {
  return c.json({ messages: emptyMessages, usage: null });
});
`,
  });

  using project = openAnalysisProject(dir.tsconfig);
  const { paths, components } = await analyze(project, {
    responseAnalyzer,
    types: { UIMessage: { $ref: '#/components/schemas/JsonObject' } },
  });
  const document = new AnalyzedDocument({ paths, components });
  await test.each(['GET /satisfied', 'GET /annotated'] as const, (endpoint) =>
    t.test(`${endpoint} documents its messages as the mapped type`, () => {
      const body = document.body(endpoint, 200);
      const messages = document.property(body, 'messages');
      assert.deepStrictEqual(document.items(messages), {
        $ref: '#/components/schemas/JsonObject',
      });
    }),
  );
  const output = join(dir.path, 'client');
  await generate(
    {
      openapi: '3.1.0',
      info: { title: 'Chats', version: '1.0.0' },
      paths,
      components: {
        ...components,
        schemas: {
          ...components.schemas,
          JsonObject: { type: 'object', additionalProperties: {} },
        },
      },
    },
    {
      output,
      name: 'Chats',
      packageName: '@acme/sdk',
      readme: false,
      mode: 'full',
    },
  );
  const consumerPath = join(output, 'src', 'consumer.ts');
  await writeFile(
    consumerPath,
    `import type { ChatsEndpoints } from './index.ts';
import type { JsonObject } from './models/index.ts';
declare const satisfied: ChatsEndpoints['GET /satisfied']['output'];
declare const annotated: ChatsEndpoints['GET /annotated']['output'];
const satisfiedMessages: JsonObject[] = satisfied.messages;
const annotatedMessages: JsonObject[] = annotated.messages;
const satisfiedRecords: Array<Record<string, unknown>> = satisfied.messages;
const annotatedRecords: Array<Record<string, unknown>> = annotated.messages;
// @ts-expect-error A message is an object, not a number.
const satisfiedBad: number = satisfied.messages[0];
// @ts-expect-error A message is an object, not a number.
const annotatedBad: number = annotated.messages[0];
void [satisfiedMessages, annotatedMessages, satisfiedRecords, annotatedRecords, satisfiedBad, annotatedBad];
`,
  );
  const { files, diagnostics } = typecheck(join(output, 'tsconfig.json'));
  assert.ok(files.includes(consumerPath));
  assert.deepEqual(diagnostics, []);
});
