import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import {
  analysisWorkspace,
  analyzedDocument,
  typecheck,
} from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

const route = `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi transcribe */
app.post('/chat/:chatId/transcription', validate('multipart/form-data', (payload) => ({
  chatId: { select: payload.params.chatId, against: z.string() },
  file: { select: payload.body.file, against: z.instanceof(Blob) },
})), (c) => {
  return c.json({ text: '' });
});
`;

describe('a required multipart Blob beside a path param', () => {
  test('stays in the multipart body schema required list', async () => {
    const document = await analyzedDocument({ 'route.ts': route }, (project) =>
      analyze(project, { responseAnalyzer }),
    );

    const endpoint = 'POST /chat/{chatId}/transcription';
    const body = document.requestBody(endpoint, 'multipart/form-data');
    assert.deepStrictEqual(document.inline(body).required, ['file']);
    assert.deepStrictEqual(document.operation(endpoint).parameters, [
      {
        in: 'path',
        name: 'chatId',
        required: true,
        schema: { type: 'string' },
      },
    ]);
  });

  test('generated client types file as required', async () => {
    await using dir = await analysisWorkspace('required-multipart-blob-', {
      'route.ts': route,
    });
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
    const configPath = join(output, 'tsconfig.json');
    const consumerPath = join(output, 'src', 'consumer.ts');
    await writeFile(
      consumerPath,
      `import { createChat } from './index.ts';
const client = createChat({ baseUrl: 'https://example.test' });
await client.request('POST /chat/{chatId}/transcription', {
  chatId: 'c1',
  file: new Blob([]),
});
// @ts-expect-error file is required.
await client.request('POST /chat/{chatId}/transcription', { chatId: 'c1' });
`,
    );

    const { files, diagnostics } = typecheck(configPath);

    assert.ok(files.includes(consumerPath));
    assert.deepStrictEqual(diagnostics, []);
  });
});
