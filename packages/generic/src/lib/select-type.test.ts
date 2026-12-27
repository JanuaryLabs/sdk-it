import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { typecheck, workspaceDirectory } from '@sdk-it/testing';

/** The errors of `app` in a consumer's own compile, each with the line it is on. */
async function compileApp(app: string, noUncheckedIndexedAccess: boolean) {
  await using workspace = await workspaceDirectory('select-type-');
  await writeFile(join(workspace.path, 'app.ts'), app);
  const { files, diagnostics } = typecheck({
    tsconfig: {
      compilerOptions: {
        target: 'ESNext',
        module: 'ESNext',
        moduleResolution: 'bundler',
        strict: true,
        noUncheckedIndexedAccess,
        skipLibCheck: true,
        noEmit: true,
      },
      include: ['app.ts'],
    },
    directory: workspace.path,
  });
  assert.ok(
    files.some((file) =>
      file.endsWith('/hono/dist/lib/runtime/validator.d.ts'),
    ),
    'the app reads the declarations of @sdk-it/hono/runtime',
  );
  const lines = app.split('\n');
  return diagnostics.map(({ line, message }) => ({
    code: line === undefined ? undefined : lines[line - 1]?.trim(),
    message,
  }));
}

const conditionalSelect = `
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

declare const flag: boolean;

export const conditional = validate((payload) => ({
  a: { select: flag ? payload.query.a : undefined, against: z.string() },
}));
`;

const undefinedSelect = `
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const nothing = validate(() => ({
  a: { select: undefined, against: z.string() },
}));
`;

const legalSelects = `
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono()
  .post(
    '/named',
    validate((payload) => ({
      a: { select: payload.query.a, against: z.coerce.number() },
      token: { select: payload.headers['x-token'], against: z.string().optional() },
      made: { select: payload.body.constructor, against: z.boolean() },
    })),
    (c) => {
      const a: number = c.var.input.a;
      const token: string | undefined = c.var.input.token;
      const made: boolean = c.var.input.made;
      return c.json({ a, token, made });
    },
  )
  .post(
    '/whole',
    validate((payload) => ({
      note: { select: payload.body, against: z.object({ text: z.string() }) },
    })),
    (c) => {
      const note: { text: string } = c.var.input.note;
      return c.json(note);
    },
  )
  .post(
    '/destructured',
    validate(({ body }) => ({
      a: { select: body.a, against: z.string() },
    })),
    (c) => {
      const a: string = c.var.input.a;
      return c.json({ a });
    },
  );
`;

void test('without noUncheckedIndexedAccess, a select that can be undefined is a type error', async () => {
  const errors = await compileApp(conditionalSelect, false);

  assert.equal(errors.length, 1);
  assert.equal(
    errors[0]?.code,
    'a: { select: flag ? payload.query.a : undefined, against: z.string() },',
  );
  assert.match(
    errors[0].message,
    /^Type 'FieldSelect \| undefined' is not assignable to type /,
  );
});

// The compiler gives payload.query.a and the conditional one type here, so only
// the OpenAPI analysis refuses the conditional.
void test('with noUncheckedIndexedAccess, a select that can be undefined compiles', async () => {
  const errors = await compileApp(conditionalSelect, true);

  assert.deepEqual(errors, []);
});

void test.each([false, true], (noUncheckedIndexedAccess) =>
  test(`${noUncheckedIndexedAccess ? 'with' : 'without'} noUncheckedIndexedAccess, a select of undefined alone is a type error`, async () => {
    const errors = await compileApp(undefinedSelect, noUncheckedIndexedAccess);

    assert.deepEqual(
      errors.map(({ code }) => code),
      ['a: { select: undefined, against: z.string() },'],
    );
  }),
);

void test.each([false, true], (noUncheckedIndexedAccess) =>
  test(`${noUncheckedIndexedAccess ? 'with' : 'without'} noUncheckedIndexedAccess, each read of payload is a select and c.var.input has the output types`, async () => {
    const errors = await compileApp(legalSelects, noUncheckedIndexedAccess);

    assert.deepEqual(errors, []);
  }),
);
