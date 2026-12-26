import type { NewExpression, Node } from '@typescript/native/ast';
import {
  isArrowFunction,
  isNewExpression,
  isThrowStatement,
} from '@typescript/native/ast/is';
import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  type ModuleExportResolver,
  TypeDeriver,
} from '@sdk-it/core/deriver.js';
import {
  type AnalysisProject,
  openAnalysisProject,
} from '@sdk-it/core/program.js';
import { type ThrowSite, classChain } from '@sdk-it/core/thrown.js';
import { newResponse, responseAnalyzer } from '@sdk-it/hono';

const workspaces = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  '.test-workspaces',
);

/** The routes import no zod, so no module export needs resolving. */
const noModules: ModuleExportResolver = { resolve: () => undefined };

/** A program over `route.ts`, in a folder of the repo's `.test-workspaces` that the test removes. */
async function routeProgram(route: string) {
  const directory = join(workspaces, `hono-response-analyzer-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const removal = {
    async [Symbol.asyncDispose]() {
      await rm(directory, { recursive: true, force: true });
    },
  };
  try {
    await writeFile(join(directory, 'package.json'), '{"type":"module"}');
    await writeFile(
      join(directory, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ESNext',
          module: 'ESNext',
          moduleResolution: 'bundler',
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['route.ts'],
      }),
    );
    await writeFile(join(directory, 'route.ts'), route);
    const project = openAnalysisProject(join(directory, 'tsconfig.json'));
    const routeFile = project.program.getSourceFile(
      join(await realpath(directory), 'route.ts'),
    );
    assert.ok(routeFile, 'the program reads route.ts');
    return { project, routeFile, removal };
  } catch (error) {
    await removal[Symbol.asyncDispose]();
    throw error;
  }
}

function first<T extends Node>(
  node: Node,
  is: (node: Node) => node is T,
): T | undefined {
  if (is(node)) {
    return node;
  }
  return node.forEachChild((child) => first(child, is));
}

function httpExceptionSite(
  thrown: NewExpression,
  { checker }: AnalysisProject,
): ThrowSite {
  for (const reader of responseAnalyzer.errors) {
    if ('construct' in reader && reader.declaration.name === 'HTTPException') {
      const type = checker.getTypeAtLocation(thrown);
      return {
        thrown,
        type,
        chain: classChain(type, checker),
        members: reader.construct(thrown, checker),
      };
    }
  }
  throw new Error('responseAnalyzer reads no HTTPException');
}

test('a returned new Response with a string body and no Content-Type is text/plain with the string body, as Fetch sends it', async () => {
  const { project, routeFile, removal } = await routeProgram(
    `import { Hono } from 'hono';
export const app = new Hono();
app.get('/greeting', (c) => new Response('hi'));
`,
  );
  await using _removal = removal;
  using _project = project;
  const handler = first(routeFile, isArrowFunction);
  assert.ok(handler, 'the route has a handler');
  const construction = first(handler, isNewExpression);
  assert.ok(construction, 'the route returns new Response');
  const body = construction.arguments?.[0];
  assert.ok(body, 'the Response has a body');

  const [item, ...rest] = newResponse(
    { handler, context: handler.parameters[0] },
    new TypeDeriver(project.checker, noModules),
    construction,
  );

  assert.deepStrictEqual(rest, []);
  assert.equal(item?.contentType, 'text/plain');
  assert.equal(item.statusCode, '200');
  assert.deepStrictEqual(item.headers, []);
  assert.deepStrictEqual(
    item.response,
    new TypeDeriver(project.checker, noModules).serializeNode(body),
  );
});

test("an HTTPException thrown with a res in an app with no app.onError is the res body and headers at the exception's status, as its getResponse sends", async () => {
  const { project, routeFile, removal } = await routeProgram(
    `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
export const app = new Hono();
app.get('/vault', () => {
  throw new HTTPException(401, {
    message: 'Sign in first',
    res: new Response('Unauthorized', {
      headers: { 'WWW-Authenticate': 'Bearer' },
    }),
  });
});
`,
  );
  await using _removal = removal;
  using _project = project;
  const thrown = first(routeFile, isThrowStatement)?.expression;
  assert.ok(thrown, 'the route throws');
  assert.ok(isNewExpression(thrown), 'the route throws new');
  const options = thrown.arguments?.[1];
  const res = options && first(options, isNewExpression);
  const body = res?.arguments?.[0];
  assert.ok(body, 'the options construct a Response with a body');
  const deriver = new TypeDeriver(project.checker, noModules);

  const items = responseAnalyzer.unhandled.responsesFor(
    httpExceptionSite(thrown, project),
    deriver,
  );

  assert.deepStrictEqual(items, [
    {
      headers: ['WWW-Authenticate'],
      contentType: 'text/plain',
      statusCode: '401',
      response: deriver.serializeNode(body),
    },
  ]);
});
