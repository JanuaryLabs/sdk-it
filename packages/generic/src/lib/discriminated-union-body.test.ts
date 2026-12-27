import assert from 'node:assert/strict';
import { test } from 'node:test';

import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analyzedDocument } from '@sdk-it/testing';

const routes = `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/**
 * @openapi recordIntake
 */
app.post('/patients', validate('application/json', (payload) => ({
  medications: { select: payload.body.medications, against: z.discriminatedUnion('answer', [
      z.object({ answer: z.literal('none') }),
      z.object({ answer: z.literal('yes'), entries: z.array(z.string()).min(1) }),
      z.object({ answer: z.literal('skip') }),
    ]) },
})), (c) => c.body(null, 204));
`;

test('a discriminated union body property is documented as oneOf with its discriminator', async () => {
  const document = await analyzedDocument({ 'route.ts': routes }, (project) =>
    analyze(project, { responseAnalyzer }),
  );

  const body = document.requestBody('POST /patients');
  assert.deepStrictEqual(document.property(body, 'medications'), {
    oneOf: [
      {
        type: 'object',
        properties: { answer: { type: 'string', const: 'none' } },
        required: ['answer'],
      },
      {
        type: 'object',
        properties: {
          answer: { type: 'string', const: 'yes' },
          entries: { type: 'array', items: { type: 'string' }, minItems: 1 },
        },
        required: ['answer', 'entries'],
      },
      {
        type: 'object',
        properties: { answer: { type: 'string', const: 'skip' } },
        required: ['answer'],
      },
    ],
    discriminator: { propertyName: 'answer' },
  });
});

test('an exclusive union body property is documented as oneOf without a discriminator', async () => {
  const document = await analyzedDocument(
    {
      'route.ts': `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/**
 * @openapi pickOne
 */
app.post('/picks', validate('application/json', (payload) => ({
  pick: { select: payload.body.pick, against: z.xor([z.object({ a: z.string() }), z.object({ b: z.number() })]) },
})), (c) => c.body(null, 204));
`,
    },
    (project) => analyze(project, { responseAnalyzer }),
  );

  const body = document.requestBody('POST /picks');
  assert.deepStrictEqual(document.property(body, 'pick'), {
    oneOf: [
      {
        type: 'object',
        properties: { a: { type: 'string' } },
        required: ['a'],
      },
      {
        type: 'object',
        properties: { b: { type: 'number' } },
        required: ['b'],
      },
    ],
  });
});
