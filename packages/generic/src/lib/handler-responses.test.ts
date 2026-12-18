import { TemporaryFiles } from '@zukhruf/fs';
import { describe, test } from '@zukhruf/parameterized-test';
import { Command } from '@zukhruf/process';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace, workspaceDirectory } from '@sdk-it/testing';

const compiler = findPackageJSON('@typescript/native', import.meta.url);
assert.ok(compiler, '@typescript/native resolves from this test');
const tsc = join(dirname(compiler), 'bin/tsc');

async function analyzeWorkspace(files: Record<string, string>) {
  await using workspace = await analysisWorkspace(
    'handler-responses-',
    Object.fromEntries(
      Object.entries(files).map(([file, content]) => [`src/${file}`, content]),
    ),
    { target: 'ES2022', strict: true },
  );
  using project = openAnalysisProject(workspace.tsconfig);
  const { paths } = await analyze(project, { responseAnalyzer });
  // Assert the document as consumers write it to openapi.json.
  return JSON.parse(JSON.stringify(paths));
}

/**
 * What the real validate() documents on every route, beside the handler's own
 * responses: its 400 (invalid input) and 415 (unsupported content type).
 */
const validated = {
  '400': {
    description: 'Response for 400',
    content: {
      'text/plain': {
        schema: { $ref: '#/components/schemas/validate400_text_plain' },
      },
    },
  },
  '415': {
    description: 'Response for 415',
    content: {
      'text/plain': {
        schema: { $ref: '#/components/schemas/validate415_text_plain' },
      },
    },
  },
};

const routing = `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
interface Ctx {
  json(value: unknown, status?: number): Response;
  body(value: unknown, status?: number): Response;
}
declare function flag(): boolean;
`;

describe('analyze() merges the responses a handler returns for one status', () => {
  test('two different octet-stream bodies for one status document one binary body', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}
app.get('/files', validate(() => ({})), (c: Ctx) => {
  if (flag()) {
    return c.body('plain text', 200);
  }
  return c.body(new Uint8Array([1]), 200);
});
export {};
`,
    });

    assert.deepStrictEqual(paths['/files'].get.responses['200'].content, {
      'application/octet-stream': {
        schema: { type: 'string', format: 'binary' },
      },
    });
  });

  test('two different JSON bodies for one status document both as oneOf', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}
app.get('/items', validate(() => ({})), (c: Ctx) => {
  if (flag()) {
    return c.json({ kind: 'single' as const, id: 1 }, 200);
  }
  return c.json({ kind: 'list' as const, ids: [1, 2] }, 200);
});
export {};
`,
    });

    const schema =
      paths['/items'].get.responses['200'].content['application/json'].schema;
    assert.deepStrictEqual(
      schema.oneOf.map(
        (branch: { properties: { kind: { enum: string[] } } }) =>
          branch.properties.kind.enum,
      ),
      [['single'], ['list']],
    );
  });

  test('two equal JSON bodies for one status document one schema', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}
app.get('/items', validate(() => ({})), (c: Ctx) => {
  if (flag()) {
    return c.json({ id: 1 }, 200);
  }
  return c.json({ id: 1 }, 200);
});
export {};
`,
    });

    const schema =
      paths['/items'].get.responses['200'].content['application/json'].schema;
    assert.strictEqual(schema.oneOf, undefined);
    assert.deepStrictEqual(Object.keys(schema.properties), ['id']);
  });

  test('two branches that return no body document one 204 without content', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}
app.delete('/runs/:id', validate(() => ({})), (c: Ctx) => {
  if (flag()) {
    return c.body(null, 204);
  }
  return c.body(null, 204);
});
export {};
`,
    });

    assert.deepStrictEqual(paths['/runs/{id}'].delete.responses['204'], {
      description: 'Response for 204',
    });
  });

  test('a body returned after a no-body branch for the same status is documented', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}
app.delete('/runs/:id', validate(() => ({})), (c: Ctx) => {
  if (flag()) {
    return c.body(null, 204);
  }
  return c.body('gone', 204);
});
export {};
`,
    });

    assert.deepStrictEqual(
      paths['/runs/{id}'].delete.responses['204'].content,
      {
        'application/octet-stream': {
          schema: { type: 'string', format: 'binary' },
        },
      },
    );
  });

  test('a delete that calls a store for its side effects documents one 204 without content', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}
declare function lookup(id: string): { id: string } | undefined;
declare function remove(id: string): boolean;
const store = {
  getRun(id: string) {
    return lookup(id);
  },
  deleteRun(id: string) {
    return remove(id);
  },
};
app.delete('/runs/:id', validate(() => ({})), (c: Ctx) => {
  store.getRun('1');
  store.deleteRun('1');
  return c.body(null, 204);
});
export {};
`,
    });

    assert.deepStrictEqual(paths['/runs/{id}'].delete.responses, {
      ...validated,
      '204': { description: 'Response for 204' },
    });
  });
});

function contentTypes(responses: Record<string, { content?: object }>) {
  return Object.fromEntries(
    Object.entries(responses).map(([status, response]) => [
      status,
      Object.keys(response.content ?? {}),
    ]),
  );
}

describe('analyze() documents a null raw body as no body', () => {
  // c.body() documented no body before the fix too: it is the reference form.
  const forms = [
    { call: 'c.body(null, 204)', status: '204' },
    { call: 'c.body(null, 200)', status: '200' },
    { call: 'c.body(null)', status: '200' },
    { call: 'c.body()', status: '200' },
  ];
  void test.each(forms, ({ call, status }) =>
    test(`return ${call} documents ${status} without content`, async () => {
      const paths = await analyzeWorkspace({
        'index.ts': `${routing}
app.delete('/runs/:id', validate(() => ({})), (c: Ctx) => {
  return ${call};
});
export {};
`,
      });

      assert.deepStrictEqual(paths['/runs/{id}'].delete.responses, {
        ...validated,
        [status]: { description: `Response for ${status}` },
      });
    }),
  );

  test('return new Response(null, { status: 204 }) documents 204 without content', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}
app.delete('/runs/:id', validate(() => ({})), (c: Ctx) => {
  return new Response(null, { status: 204 });
});
export {};
`,
    });

    assert.deepStrictEqual(paths['/runs/{id}'].delete.responses, {
      ...validated,
      '204': { description: 'Response for 204' },
    });
  });

  test('return c.json(null) still documents a JSON body', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}
app.delete('/runs/:id', validate(() => ({})), (c: Ctx) => {
  return c.json(null);
});
export {};
`,
    });

    assert.deepStrictEqual(contentTypes(paths['/runs/{id}'].delete.responses), {
      ...contentTypes(validated),
      '200': ['application/json'],
    });
  });
});

const helpers = `
import type { Context } from 'hono';
import { streamText } from 'hono/streaming';
declare const context: Context;
function summarize(prompt: string) {
  return streamText(context, async (stream) => {
    await stream.write(prompt);
  });
}
async function summarizeLater(prompt: string) {
  return streamText(context, async (stream) => {
    await stream.write(prompt);
  });
}
declare function send(value: unknown): void;
`;

describe('analyze() ignores what a discarded helper call returns', () => {
  const positions = [
    { position: 'statement', body: `summarize('x');` },
    { position: 'initializer', body: `const stream = summarize('x');` },
    { position: 'argument', body: `send(summarize('x'));` },
  ];
  void test.each(positions, ({ position, body }) =>
    test(`a helper called as ${position} adds no text/plain response`, async () => {
      const paths = await analyzeWorkspace({
        'index.ts': `${routing}${helpers}
app.post('/sql-agent', validate(() => ({})), (c: Ctx) => {
  ${body}
  return c.json({ output: 'select 1' });
});
export {};
`,
      });

      assert.deepStrictEqual(contentTypes(paths['/sql-agent'].post.responses), {
        ...contentTypes(validated),
        '200': ['application/json'],
      });
    }),
  );

  const nested = [
    {
      helper: 'returns the inner helper',
      code: `function prepare() { return summarize('x'); }`,
    },
    {
      helper: 'calls the inner helper',
      code: `function prepare() { summarize('x'); return 1; }`,
    },
  ];
  void test.each(nested, ({ helper, code }) =>
    test(`a discarded helper that ${helper} adds no text/plain response`, async () => {
      const paths = await analyzeWorkspace({
        'index.ts': `${routing}${helpers}
${code}
app.post('/sql-agent', validate(() => ({})), (c: Ctx) => {
  prepare();
  return c.json({ output: 'select 1' });
});
export {};
`,
      });

      assert.deepStrictEqual(contentTypes(paths['/sql-agent'].post.responses), {
        ...contentTypes(validated),
        '200': ['application/json'],
      });
    }),
  );

  test('a throw two discarded helpers deep is documented', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}${helpers}
class RunNotFound extends Error {}
function ensure(found: boolean) {
  if (!found) {
    throw new RunNotFound('Run not found');
  }
  return summarize('x');
}
function prepare() {
  ensure(flag());
  return summarize('y');
}
app.post('/sql-agent', validate(() => ({})), (c: Ctx) => {
  prepare();
  return c.json({ output: 'select 1' });
});
export {};
`,
    });

    assert.deepStrictEqual(contentTypes(paths['/sql-agent'].post.responses), {
      ...contentTypes(validated),
      '200': ['application/json'],
      '500': ['text/plain'],
    });
    assert.deepStrictEqual(
      paths['/sql-agent'].post.responses['500'].content['text/plain'].schema,
      { type: 'string', enum: ['Internal Server Error'] },
      "the RunNotFound two helpers deep is Hono's default 500 text",
    );
  });
});

describe('analyze() documents what a returned helper call returns', () => {
  const forms = [
    `return summarize('x');`,
    `return await summarizeLater('x');`,
    `return (summarize('x'));`,
    `return summarize('x') as unknown as Response;`,
    `return summarize('x') satisfies unknown;`,
    `return summarize('x')!;`,
    `return <Response>(<unknown>summarize('x'));`,
    `return flag() ? summarize('x') : summarize('y');`,
  ];
  void test.each(forms, (form) =>
    test(`${form} documents the helper's text/plain response`, async () => {
      const paths = await analyzeWorkspace({
        'index.ts': `${routing}${helpers}
app.post('/summary', validate(() => ({})), async (c: Ctx) => {
  ${form}
});
export {};
`,
      });

      assert.deepStrictEqual(contentTypes(paths['/summary'].post.responses), {
        ...contentTypes(validated),
        '200': ['text/plain'],
      });
    }),
  );

  test('a helper first called for its side effects and then returned documents its text/plain response', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}${helpers}
app.post('/summary', validate(() => ({})), (c: Ctx) => {
  summarize('warm up');
  return summarize('x');
});
export {};
`,
    });

    assert.deepStrictEqual(contentTypes(paths['/summary'].post.responses), {
      ...contentTypes(validated),
      '200': ['text/plain'],
    });
  });

  test("a concise handler body documents the helper's text/plain response", async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}${helpers}
app.post('/summary', validate(() => ({})), (c: Ctx) => summarize('x'));
export {};
`,
    });

    assert.deepStrictEqual(contentTypes(paths['/summary'].post.responses), {
      ...contentTypes(validated),
      '200': ['text/plain'],
    });
  });

  test('a return inside a nested callback adds no text/plain response', async () => {
    const paths = await analyzeWorkspace({
      'index.ts': `${routing}${helpers}
app.post('/sql-agent', validate(() => ({})), (c: Ctx) => {
  [1].map(() => {
    return summarize('x');
  });
  return c.json({ output: 'select 1' });
});
export {};
`,
    });

    assert.deepStrictEqual(contentTypes(paths['/sql-agent'].post.responses), {
      ...contentTypes(validated),
      '200': ['application/json'],
    });
  });
});

/**
 * An app whose tsconfig references a composite workspace package, the way an
 * Nx monorepo wires an app to its libraries. The package's exports point at a
 * dist folder that is never built, so the analyzer can only reach the
 * package through its source.
 */
async function analyzeWithReference(
  signal: AbortSignal,
  app: string,
  library: string,
  through: 'directory' | 'symlink' = 'directory',
) {
  await using links = await new TemporaryFiles().directory(
    'sdk-it-handler-links-',
  );
  const compilerOptions = {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'bundler',
    strict: true,
    skipLibCheck: true,
  };
  const files: Record<string, string> = {
    'tsconfig.json': JSON.stringify({
      compilerOptions,
      include: ['src/**/*'],
      references: [{ path: './packages/runs' }],
    }),
    'src/index.ts': app,
    'packages/runs/package.json': JSON.stringify({
      name: '@ws/runs',
      type: 'module',
      exports: {
        '.': { types: './dist/index.d.ts', default: './dist/index.js' },
      },
    }),
    'packages/runs/tsconfig.json': JSON.stringify({
      compilerOptions: {
        ...compilerOptions,
        composite: true,
        declaration: true,
        rootDir: 'src',
        outDir: 'dist',
      },
      include: ['src/**/*'],
    }),
    'packages/runs/src/index.ts': library,
  };
  await using dir = await workspaceDirectory('handler-references-');
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir.path, name)), { recursive: true });
    await writeFile(join(dir.path, name), content);
  }
  await mkdir(join(dir.path, 'node_modules/@ws'), { recursive: true });
  await symlink(
    join(dir.path, 'packages/runs'),
    join(dir.path, 'node_modules/@ws/runs'),
    'dir',
  );
  // The app imports the built declarations, as after the monorepo's build.
  const build = await new Command(
    process.execPath,
    [tsc, '--build', join(dir.path, 'packages/runs')],
    { env: process.env, clock: globalThis },
  ).run({ signal });
  assert.equal(build.exitCode, 0, build.output);
  let root = dir.path;
  if (through === 'symlink') {
    root = join(links.path, 'workspace');
    await symlink(dir.path, root, 'dir');
  }
  using project = openAnalysisProject(join(root, 'tsconfig.json'));
  const { paths } = await analyze(project, { responseAnalyzer });
  return JSON.parse(JSON.stringify(paths));
}

describe('analyze() reads the source of a referenced workspace package', () => {
  const library = `
import type { Context } from 'hono';
import { streamText } from 'hono/streaming';
export class RunNotFound extends Error {}
export function ensureRun(found: boolean): void {
  if (!found) {
    throw new RunNotFound('Run not found');
  }
}
declare const context: Context;
export async function summarizeRun(id: string) {
  return streamText(context, async (stream) => {
    await stream.write(id);
  });
}
export async function toSql(input: string) {
  return streamText(context, async (stream) => {
    await stream.write(input);
  });
}
`;

  test('a package helper the handler awaits for a value adds no text/plain response', async (t) => {
    const paths = await analyzeWithReference(
      t.signal,
      `${routing}
import { toSql } from '@ws/runs';
app.post('/sql-agent', validate(() => ({})), async (c: Ctx) => {
  const result = await toSql('list runs');
  return c.json({ output: String(result) });
});
`,
      library,
    );

    assert.deepStrictEqual(contentTypes(paths['/sql-agent'].post.responses), {
      ...contentTypes(validated),
      '200': ['application/json'],
    });
  });

  test('a throw in a package helper is documented when the workspace is opened through a symlink', async (t) => {
    const paths = await analyzeWithReference(
      t.signal,
      `${routing}
import { ensureRun } from '@ws/runs';
app.delete('/runs/:id', validate(() => ({})), (c: Ctx) => {
  ensureRun(flag());
  return c.json({ deleted: true });
});
`,
      library,
      'symlink',
    );

    assert.deepStrictEqual(contentTypes(paths['/runs/{id}'].delete.responses), {
      ...contentTypes(validated),
      '200': ['application/json'],
      '500': ['text/plain'],
    });
  });

  test('a throw in a package helper the handler calls is documented', async (t) => {
    const paths = await analyzeWithReference(
      t.signal,
      `${routing}
import { ensureRun } from '@ws/runs';
app.delete('/runs/:id', validate(() => ({})), (c: Ctx) => {
  ensureRun(flag());
  return c.json({ deleted: true });
});
`,
      library,
    );

    assert.deepStrictEqual(contentTypes(paths['/runs/{id}'].delete.responses), {
      ...contentTypes(validated),
      '200': ['application/json'],
      '500': ['text/plain'],
    });
  });

  test('a returned package helper call documents its text/plain response', async (t) => {
    const paths = await analyzeWithReference(
      t.signal,
      `${routing}
import { summarizeRun } from '@ws/runs';
app.post('/runs/:id/summary', validate(() => ({})), async (c: Ctx) => {
  return await summarizeRun('x');
});
`,
      library,
    );

    assert.deepStrictEqual(
      contentTypes(paths['/runs/{id}/summary'].post.responses),
      { ...contentTypes(validated), '200': ['text/plain'] },
    );
  });
});
