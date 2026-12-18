import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace } from '@sdk-it/testing';

void test('two routes that return different interfaces with one name fail analysis, naming both declarations', async () => {
  // Arrange
  await using workspace = await analysisWorkspace('component-names-', {
    'drugs.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Match {
  rxcui: string;
  name: string;
}

export const drugs = new Hono();

declare function search(): Match[];

/** @openapi searchDrugs */
drugs.get('/drugs', validate(() => ({})), (c) => {
  return c.json(search());
});
`,
    'conditions.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Match {
  code: string;
  title: string;
}

export const conditions = new Hono();

declare function search(): Match[];

/** @openapi searchConditions */
conditions.get('/conditions', validate(() => ({})), (c) => {
  return c.json(search());
});
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);

  // Act
  const analysis = analyze(project, { responseAnalyzer });

  // Assert
  await assert.rejects(analysis, (error: Error) => {
    assert.match(
      error.message,
      /two different declarations share the component name "Match": Match at .*(drugs|conditions)\.ts:4:1 and Match at .*(drugs|conditions)\.ts:4:1; rename one of them/,
    );
    assert.match(error.message, /drugs\.ts:4:1/);
    assert.match(error.message, /conditions\.ts:4:1/);
    return true;
  });
});

void test('two routes that return the same interface share one component', async () => {
  // Arrange
  await using workspace = await analysisWorkspace('component-names-', {
    'match.ts': `export interface Match {
  code: string;
}
`,
    'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import type { Match } from './match.ts';

export const app = new Hono();

declare function search(): Match[];
declare function first(): Match;

/** @openapi searchMatches */
app.get('/matches', validate(() => ({})), (c) => {
  return c.json(search());
});

/** @openapi firstMatch */
app.get('/matches/first', validate(() => ({})), (c) => {
  return c.json(first());
});
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);

  // Act
  const spec = await analyze(project, { responseAnalyzer });

  // Assert
  assert.deepStrictEqual(spec.components.schemas?.['Match'], {
    type: 'object',
    required: ['code'],
    additionalProperties: false,
    properties: { code: { type: 'string' } },
  });
  assert.deepStrictEqual(
    spec.paths['/matches/first']?.get?.responses?.['200']?.content?.[
      'application/json'
    ]?.schema,
    { $ref: '#/components/schemas/Match' },
  );
});

void test.each(
  [
    ['the instantiation first', ["Box<'x'>", 'Box_x']],
    ['the interface first', ['Box_x', "Box<'x'>"]],
  ],
  ([order, [first, second]]: [string, [string, string]]) =>
    test(`an interface whose name is a generic instantiation's name fails analysis, naming both (${order})`, async () => {
      // Arrange
      await using workspace = await analysisWorkspace('component-names-', {
        'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Box<T> {
  v: T;
}

interface Box_x {
  w: number;
}

export const app = new Hono();

declare function first(): ${first};
declare function second(): ${second};

/** @openapi getFirst */
app.get('/first', validate(() => ({})), (c) => {
  return c.json(first());
});

/** @openapi getSecond */
app.get('/second', validate(() => ({})), (c) => {
  return c.json(second());
});
`,
      });
      using project = openAnalysisProject(workspace.tsconfig);

      // Act
      const analysis = analyze(project, { responseAnalyzer });

      // Assert
      await assert.rejects(analysis, (error: Error) => {
        assert.match(
          error.message,
          /two different declarations share the component name "Box_x": .*; rename one of them/,
        );
        assert.match(error.message, /Box<"x"> at \S*route\.ts:4:1/);
        assert.match(error.message, /Box_x at \S*route\.ts:8:1/);
        return true;
      });
    }),
);

void test('two routes that return different classes with one name fail analysis, naming both declarations', async () => {
  // Arrange
  await using workspace = await analysisWorkspace('component-names-', {
    'a.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

class Match {
  code = '';
}

export const a = new Hono();

/** @openapi matchA */
a.get('/a', validate(() => ({})), (c) => {
  return c.json(new Match());
});
`,
    'b.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

class Match {
  title = 0;
}

export const b = new Hono();

/** @openapi matchB */
b.get('/b', validate(() => ({})), (c) => {
  return c.json(new Match());
});
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);

  // Act
  const analysis = analyze(project, { responseAnalyzer });

  // Assert
  await assert.rejects(analysis, (error: Error) => {
    assert.match(
      error.message,
      /two different declarations share the component name "Match": .*; rename one of them/,
    );
    assert.match(error.message, /a\.ts:4:1/);
    assert.match(error.message, /b\.ts:4:1/);
    return true;
  });
});
