import { describe, test } from '@zukhruf/parameterized-test';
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

const route = `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface AuthSession {
  userId: string;
}

interface Message {
  id: string;
  replyToMessageId: string | null;
  replyToExcerpt: string | null;
}

export const app = new Hono();

function findSession(): AuthSession | null {
  return null;
}

function findMessage(): Message {
  return { id: 'm1', replyToMessageId: null, replyToExcerpt: null };
}

/** @openapi getSession */
app.get('/session', validate(() => ({})), (c) => {
  const session = findSession();
  return c.json(session);
});

/** @openapi getMessage */
app.get('/message', validate(() => ({})), (c) => {
  return c.json(findMessage());
});
`;

const strictness = {
  'strict: true': { strict: true },
  'no strict flags': {},
} as const;

function workspace(compilerOptions: Record<string, unknown>) {
  return analysisWorkspace(
    'nullable-responses-',
    { 'route.ts': route },
    compilerOptions,
  );
}

describe('nullable response types keep null', () => {
  void test.each(Object.entries(strictness), ([label, compilerOptions]) =>
    test(`a handler returning AuthSession | null documents a nullable body (${label})`, async () => {
      await using dir = await workspace(compilerOptions);
      using project = openAnalysisProject(dir.tsconfig);
      const document = new AnalyzedDocument(
        await analyze(project, { responseAnalyzer }),
      );

      assert.deepStrictEqual(
        document.branches(document.inline(document.body('GET /session', 200))),
        [
          { type: 'null' },
          {
            type: 'object',
            properties: { userId: { type: 'string' } },
            required: ['userId'],
            additionalProperties: false,
          },
        ],
      );
    }),
  );

  void test.each(Object.entries(strictness), ([label, compilerOptions]) =>
    test(`string | null fields stay required and nullable (${label})`, async () => {
      await using dir = await workspace(compilerOptions);
      using project = openAnalysisProject(dir.tsconfig);
      const document = new AnalyzedDocument(
        await analyze(project, { responseAnalyzer }),
      );

      const message = document.resolve(document.body('GET /message', 200));
      assert.deepStrictEqual(message.required, [
        'id',
        'replyToExcerpt',
        'replyToMessageId',
      ]);
      const nullableString = [{ type: 'null' }, { type: 'string' }];
      const messageId = document.property(message, 'replyToMessageId');
      assert.deepStrictEqual(
        document.branches(document.inline(messageId)),
        nullableString,
      );
      const excerpt = document.property(message, 'replyToExcerpt');
      assert.deepStrictEqual(
        document.branches(document.inline(excerpt)),
        nullableString,
      );
    }),
  );

  test('generated client forces a null check on the session and types nullable fields as string | null', async () => {
    await using dir = await workspace({ strict: true });
    using project = openAnalysisProject(dir.tsconfig);
    const spec = await analyze(project, { responseAnalyzer });
    const output = join(dir.path, 'client');
    await generate(
      {
        openapi: '3.1.0',
        info: { title: 'Chat', version: '1.0.0' },
        paths: spec.paths,
        components: spec.components,
      },
      {
        output,
        name: 'Chat',
        packageName: '@acme/sdk',
        readme: false,
        mode: 'full',
      },
    );
    const consumerPath = join(output, 'src', 'consumer.ts');
    await writeFile(
      consumerPath,
      `import { createChat } from './index.ts';
const client = createChat({ baseUrl: 'https://example.test' });
const session = await client.request('GET /session', {});
// @ts-expect-error session is null when nobody is signed in.
const unchecked: string = session.userId;
const checked: string | undefined = session === null ? undefined : session.userId;
const msg = await client.request('GET /message', {});
const r: string | null = msg.replyToMessageId;
const e: string | null = msg.replyToExcerpt;
// @ts-expect-error replyToMessageId can be null.
const notNull: string = msg.replyToMessageId;
void [unchecked, checked, r, e, notNull];
`,
    );

    const { files, diagnostics } = typecheck(join(output, 'tsconfig.json'));

    assert.ok(files.includes(consumerPath));
    assert.deepStrictEqual(diagnostics, []);
  });
});
