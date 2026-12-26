import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import {
  AnalyzedDocument,
  analysisWorkspace,
  analyzedDocument,
  typecheck,
} from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

/** Analyzes `route.ts` and returns its document. */
function documented(route: string): Promise<AnalyzedDocument> {
  return analyzedDocument({ 'route.ts': route }, (project) =>
    analyze(project, { responseAnalyzer }),
  );
}

describe('a generic interface used with different type arguments', () => {
  test('the document and the client type each instantiation with its own type argument', async () => {
    await using workspace = await analysisWorkspace('generic-interface-', {
      'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Box<T> {
  v: T;
}

export const app = new Hono();

function load(): { a: Box<'x'>; b: Box<'y'> } {
  return { a: { v: 'x' }, b: { v: 'y' } };
}

/** @openapi getBoxes */
app.get('/boxes', validate(() => ({})), (c) => {
  return c.json(load());
});
`,
    });
    using project = openAnalysisProject(workspace.tsconfig);
    const spec = await analyze(project, { responseAnalyzer });
    const document = new AnalyzedDocument(spec);
    const body = document.body('GET /boxes', 200);
    const value = (box: string) =>
      document.property(document.resolve(document.property(body, box)), 'v');
    const output = join(workspace.path, 'client');
    await generate(
      {
        openapi: '3.1.0',
        info: { title: 'Boxes', version: '1.0.0' },
        paths: spec.paths,
        components: spec.components,
      },
      {
        output,
        name: 'Boxes',
        packageName: '@acme/sdk',
        readme: false,
        mode: 'full',
      },
    );
    const consumerPath = join(output, 'src', 'consumer.ts');
    await writeFile(
      consumerPath,
      `import { createBoxes } from './index.ts';
const client = createBoxes({ baseUrl: 'https://example.test' });
const boxes = await client.request('GET /boxes', {});
const a: 'x' = boxes.a.v;
const b: 'y' = boxes.b.v;
// @ts-expect-error b is a Box<'y'>, so its v is never 'x'.
const wrong: 'x' = boxes.b.v;
void [a, b, wrong];
`,
    );

    const { files, diagnostics } = typecheck(join(output, 'tsconfig.json'));

    assert.deepStrictEqual(value('a'), { type: 'string', enum: ['x'] });
    assert.deepStrictEqual(value('b'), { type: 'string', enum: ['y'] });
    assert.ok(files.includes(consumerPath));
    assert.deepStrictEqual(diagnostics, []);
  });

  test("Meddit's readings: creatinine, weight and height each carry their own unit", async () => {
    await using workspace = await analysisWorkspace('generic-interface-', {
      'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface RecordedReading<Unit extends string> {
  value: number;
  unit: Unit;
  measuredAt: Date;
}

interface CalculatorInputs {
  creatinine: RecordedReading<'mg/dL' | 'umol/L'> & { ageYears: number };
  weight: RecordedReading<'kg' | '[lb_av]'> | null;
  height: RecordedReading<'cm' | '[in_i]'> | null;
}

export const app = new Hono();

declare function load(): CalculatorInputs;

/** @openapi getCalculatorInputs */
app.get('/calculator-inputs', validate(() => ({})), (c) => {
  return c.json(load());
});
`,
    });
    using project = openAnalysisProject(workspace.tsconfig);
    const spec = await analyze(project, { responseAnalyzer });
    const document = new AnalyzedDocument(spec);
    const inputs = document.resolve(
      document.body('GET /calculator-inputs', 200),
    );
    const units = (reading: string) =>
      document
        .branches(document.property(inputs, reading))
        .filter(({ type }) => type !== 'null')
        .map((branch) => document.property(branch, 'unit'))
        .map((unit) => document.literals(unit));
    const output = join(workspace.path, 'client');
    await generate(
      {
        openapi: '3.1.0',
        info: { title: 'Calculators', version: '1.0.0' },
        paths: spec.paths,
        components: spec.components,
      },
      {
        output,
        name: 'Calculators',
        packageName: '@acme/sdk',
        readme: false,
        mode: 'full',
      },
    );
    const consumerPath = join(output, 'src', 'consumer.ts');
    await writeFile(
      consumerPath,
      `import { createCalculators } from './index.ts';
const client = createCalculators({ baseUrl: 'https://example.test' });
const inputs = await client.request('GET /calculator-inputs', {});
type CreatinineUnit = typeof inputs.creatinine.unit;
type WeightUnit = NonNullable<typeof inputs.weight>['unit'];
type HeightUnit = NonNullable<typeof inputs.height>['unit'];
const age: number = inputs.creatinine.ageYears;
const mgdl: CreatinineUnit = 'mg/dL';
const umol: CreatinineUnit = 'umol/L';
// @ts-expect-error a creatinine is never in kg.
const creatinineKg: CreatinineUnit = 'kg';
const kg: WeightUnit = 'kg';
const lb: WeightUnit = '[lb_av]';
// @ts-expect-error a weight is never in mg/dL.
const weightMgdl: WeightUnit = 'mg/dL';
const cm: HeightUnit = 'cm';
const inch: HeightUnit = '[in_i]';
// @ts-expect-error a height is never in kg.
const heightKg: HeightUnit = 'kg';
void [age, mgdl, umol, creatinineKg, kg, lb, weightMgdl, cm, inch, heightKg];
`,
    );

    const { files, diagnostics } = typecheck(join(output, 'tsconfig.json'));

    assert.deepStrictEqual(units('creatinine'), [['mg/dL', 'umol/L']]);
    assert.deepStrictEqual(units('weight'), [['[lb_av]', 'kg']]);
    assert.deepStrictEqual(units('height'), [['[in_i]', 'cm']]);
    assert.ok(files.includes(consumerPath));
    assert.deepStrictEqual(diagnostics, []);
  });

  test('a non-generic interface used twice is one shared named component', async () => {
    const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Ticket {
  id: string;
}

export const app = new Hono();

declare function load(): { a: Ticket; b: Ticket };

/** @openapi getTickets */
app.get('/tickets', validate(() => ({})), (c) => {
  return c.json(load());
});
`);

    const body = document.inline(document.body('GET /tickets', 200));
    assert.deepStrictEqual(body.properties, {
      a: { $ref: '#/components/schemas/Ticket' },
      b: { $ref: '#/components/schemas/Ticket' },
    });
    assert.deepStrictEqual(document.component('Ticket'), {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    });
  });

  test('two instantiations of a self-referencing generic interface are distinct, deterministic components', async () => {
    const files = {
      'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Tree<T> {
  value: T;
  children: Tree<T>[];
}

export const app = new Hono();

declare function load(): { a: Tree<'x'>; b: Tree<'y'> };

/** @openapi getTrees */
app.get('/trees', validate(() => ({})), (c) => {
  return c.json(load());
});
`,
    };
    await using workspace = await analysisWorkspace(
      'generic-interface-',
      files,
    );
    // The same routes with the fields swapped, so the second analysis meets
    // Tree<'y'> first.
    await using again = await analysisWorkspace('generic-interface-', {
      'route.ts': files['route.ts'].replace(
        "{ a: Tree<'x'>; b: Tree<'y'> }",
        "{ a: Tree<'y'>; b: Tree<'x'> }",
      ),
    });
    using project = openAnalysisProject(workspace.tsconfig);
    using projectAgain = openAnalysisProject(again.tsconfig);
    const spec = await analyze(project, { responseAnalyzer });
    const specAgain = await analyze(projectAgain, { responseAnalyzer });
    const document = new AnalyzedDocument(spec);
    const documentAgain = new AnalyzedDocument(specAgain);
    const output = join(workspace.path, 'client');
    await generate(
      {
        openapi: '3.1.0',
        info: { title: 'Trees', version: '1.0.0' },
        paths: spec.paths,
        components: spec.components,
      },
      {
        output,
        name: 'Trees',
        packageName: '@acme/sdk',
        readme: false,
        mode: 'full',
      },
    );
    const consumerPath = join(output, 'src', 'consumer.ts');
    await writeFile(
      consumerPath,
      `import { createTrees } from './index.ts';
const client = createTrees({ baseUrl: 'https://example.test' });
const trees = await client.request('GET /trees', {});
const a: 'x' = trees.a.value;
const aChildren: 'x'[] = trees.a.children.map((child) => child.value);
const b: 'y' = trees.b.value;
const bChildren: 'y'[] = trees.b.children.map((child) => child.value);
// @ts-expect-error b is a Tree<'y'>, so its children are never Tree<'x'>.
const wrong: 'x'[] = trees.b.children.map((child) => child.value);
void [a, aChildren, b, bChildren, wrong];
`,
    );

    const { files: checked, diagnostics } = typecheck(
      join(output, 'tsconfig.json'),
    );

    const x = { $ref: '#/components/schemas/Tree_x' };
    const y = { $ref: '#/components/schemas/Tree_y' };
    const body = document.inline(document.body('GET /trees', 200));
    assert.deepStrictEqual(body.properties, { a: x, b: y });
    assert.deepStrictEqual(document.component('Tree_x').properties, {
      children: { type: 'array', items: x },
      value: { type: 'string', enum: ['x'] },
    });
    assert.deepStrictEqual(document.component('Tree_y').properties, {
      children: { type: 'array', items: y },
      value: { type: 'string', enum: ['y'] },
    });
    const bodyAgain = documentAgain.inline(
      documentAgain.body('GET /trees', 200),
    );
    assert.deepStrictEqual(specAgain.components, spec.components);
    assert.deepStrictEqual(bodyAgain.properties, { a: y, b: x });
    assert.ok(checked.includes(consumerPath));
    assert.deepStrictEqual(diagnostics, []);
  });

  test('two instantiations whose names clean to the same text stay distinct components', async () => {
    const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Box<T> {
  v: T;
}

export const app = new Hono();

declare function load(): { a: Box<'a-b'>; b: Box<'a_b'> };

/** @openapi getBoxes */
app.get('/boxes', validate(() => ({})), (c) => {
  return c.json(load());
});
`);

    const body = document.inline(document.body('GET /boxes', 200));
    assert.deepStrictEqual(body.properties, {
      a: { $ref: '#/components/schemas/Box_a_b' },
      b: { $ref: '#/components/schemas/Box_a_b_2' },
    });
    assert.deepStrictEqual(document.component('Box_a_b').properties, {
      v: { type: 'string', enum: ['a-b'] },
    });
    assert.deepStrictEqual(document.component('Box_a_b_2').properties, {
      v: { type: 'string', enum: ['a_b'] },
    });
  });

  test('a generic interface that references this keeps its name when its type arguments are the defaults', async () => {
    const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Linked<T = string> {
  value: T;
  next: this | null;
}

export const app = new Hono();

declare function load(): { a: Linked; b: Linked<'x'> };

/** @openapi getLinks */
app.get('/links', validate(() => ({})), (c) => {
  return c.json(load());
});
`);

    const body = document.inline(document.body('GET /links', 200));
    assert.deepStrictEqual(body.properties, {
      a: { $ref: '#/components/schemas/Linked' },
      b: { $ref: '#/components/schemas/Linked_x' },
    });
    assert.deepStrictEqual(
      document.property(document.component('Linked_x'), 'value'),
      { type: 'string', enum: ['x'] },
    );
  });

  test('an instantiation whose type arguments spell a long name gets a bounded name, and the client generates and type-checks', async () => {
    const fields = Array.from(
      { length: 14 },
      (_, index) => `field${index}OfTheRow: string;`,
    ).join(' ');
    await using workspace = await analysisWorkspace('generic-interface-', {
      'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Page<T, M> {
  items: T[];
  meta: M;
}

export const app = new Hono();

declare function load(): Page<
  { ${fields} },
  { cursorForTheNextPageOfResults: string; totalNumberOfMatchingRows: number }
>;

/** @openapi listRows */
app.get('/rows', validate(() => ({})), (c) => {
  return c.json(load());
});
`,
    });
    using project = openAnalysisProject(workspace.tsconfig);
    const spec = await analyze(project, { responseAnalyzer });
    const document = new AnalyzedDocument(spec);
    const output = join(workspace.path, 'client');
    await generate(
      {
        openapi: '3.1.0',
        info: { title: 'Rows', version: '1.0.0' },
        paths: spec.paths,
        components: spec.components,
      },
      {
        output,
        name: 'Rows',
        packageName: '@acme/rows',
        readme: false,
        mode: 'full',
      },
    );
    const consumerPath = join(output, 'src', 'consumer.ts');
    await writeFile(
      consumerPath,
      `import { createRows } from './index.ts';
const client = createRows({ baseUrl: 'https://example.test' });
const page = await client.request('GET /rows', {});
const first: string | undefined = page.items[0]?.field13OfTheRow;
const cursor: string = page.meta.cursorForTheNextPageOfResults;
// @ts-expect-error totalNumberOfMatchingRows is a number, never a string.
const wrong: string = page.meta.totalNumberOfMatchingRows;
void [first, cursor, wrong];
`,
    );

    const { files, diagnostics } = typecheck(join(output, 'tsconfig.json'));

    const [name = 'no page component'] = document
      .componentNames()
      .filter((component) => component.startsWith('Page'));
    assert.deepStrictEqual(document.body('GET /rows', 200), {
      $ref: `#/components/schemas/${name}`,
    });
    assert.ok(
      name.length <= 64,
      `${name} has ${String(name.length)} characters`,
    );
    assert.match(
      name,
      /^Page_field0OfTheRow_string_field1OfTheRow_string_[0-9a-f]{8}$/,
    );
    const page = document.component(name);
    const row = document.items(document.property(page, 'items'));
    const meta = document.inline(document.property(page, 'meta'));
    assert.equal(document.propertyNames(row).length, 14);
    assert.deepStrictEqual(meta.properties, {
      cursorForTheNextPageOfResults: { type: 'string' },
      totalNumberOfMatchingRows: { type: 'number' },
    });
    assert.ok(files.includes(consumerPath));
    assert.deepStrictEqual(diagnostics, []);
  });

  test('two instantiations whose long names differ only past the bound are distinct components, named the same whichever a route meets first', async () => {
    const fields = (field10: string) =>
      Array.from(
        { length: 14 },
        (_, index) =>
          `field${index}OfTheRow: ${index === 10 ? field10 : 'string'};`,
      ).join(' ');
    const route = (
      first: string,
      second: string,
    ) => `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Page<T> {
  items: T[];
}

export const app = new Hono();

declare function load(): { a: Page<{ ${first} }>; b: Page<{ ${second} }> };

/** @openapi listRows */
app.get('/rows', validate(() => ({})), (c) => {
  return c.json(load());
});
`;
    await using workspace = await analysisWorkspace('generic-interface-', {
      'route.ts': route(fields('string'), fields('number')),
    });
    await using again = await analysisWorkspace('generic-interface-', {
      'route.ts': route(fields('number'), fields('string')),
    });
    using project = openAnalysisProject(workspace.tsconfig);
    using projectAgain = openAnalysisProject(again.tsconfig);
    const spec = await analyze(project, { responseAnalyzer });
    const specAgain = await analyze(projectAgain, { responseAnalyzer });
    const document = new AnalyzedDocument(spec);
    const documentAgain = new AnalyzedDocument(specAgain);
    const body = document.body('GET /rows', 200);
    const a = document.property(body, 'a');
    const b = document.property(body, 'b');
    const names = document
      .componentNames()
      .filter((name) => name.startsWith('Page'));
    const field10 = (page: typeof a) =>
      document.property(
        document.items(document.property(document.resolve(page), 'items')),
        'field10OfTheRow',
      );

    assert.notDeepStrictEqual(a, b);
    assert.deepStrictEqual(
      new Set([a, b]),
      new Set(names.map((name) => ({ $ref: `#/components/schemas/${name}` }))),
    );
    assert.deepStrictEqual(
      names.filter((name) => name.length > 64),
      [],
    );
    assert.deepStrictEqual(field10(a), { type: 'string' });
    assert.deepStrictEqual(field10(b), { type: 'number' });
    const bodyAgain = documentAgain.inline(
      documentAgain.body('GET /rows', 200),
    );
    assert.deepStrictEqual(bodyAgain.properties, { a: b, b: a });
    assert.deepStrictEqual(specAgain.components, spec.components);
  });
});

describe('a recursive generic type alias used with different type arguments', () => {
  test('each instantiation is its own component with its own members and self $ref, and one used twice is one component', async () => {
    const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

type Tree<T> = { value: T; children: Tree<T>[] };

export const app = new Hono();

declare function load(): { a: Tree<'x'>; b: Tree<'y'>; c: Tree<'x'> };

/** @openapi getTrees */
app.get('/trees', validate(() => ({})), (c) => {
  return c.json(load());
});
`);

    const tree = (name: string, value: string) => ({
      type: 'object',
      properties: {
        children: {
          type: 'array',
          items: { $ref: `#/components/schemas/${name}` },
        },
        value: { type: 'string', enum: [value] },
      },
      required: ['children', 'value'],
      additionalProperties: false,
    });
    const body = document.inline(document.body('GET /trees', 200));
    assert.deepStrictEqual(body.properties, {
      a: tree('Tree_x', 'x'),
      b: tree('Tree_y', 'y'),
      c: tree('Tree_x', 'x'),
    });
    assert.deepStrictEqual(document.component('Tree_x'), tree('Tree_x', 'x'));
    assert.deepStrictEqual(document.component('Tree_y'), tree('Tree_y', 'y'));
    assert.equal(document.componentNames().includes('Tree'), false);
  });

  test('an instantiation whose type arguments are the defaults keeps the alias name', async () => {
    const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

type Tree<T = string> = { value: T; children: Tree<T>[] };

export const app = new Hono();

declare function load(): { a: Tree; b: Tree<'x'> };

/** @openapi getTrees */
app.get('/trees', validate(() => ({})), (c) => {
  return c.json(load());
});
`);

    const body = document.body('GET /trees', 200);
    assert.deepStrictEqual(
      document
        .componentNames()
        .filter((name) => name.startsWith('Tree'))
        .toSorted(),
      ['Tree', 'Tree_x'],
    );
    assert.deepStrictEqual(
      document.items(document.property(body, 'a', 'children')),
      { $ref: '#/components/schemas/Tree' },
    );
    assert.deepStrictEqual(
      document.items(document.property(body, 'b', 'children')),
      { $ref: '#/components/schemas/Tree_x' },
    );
  });
});
