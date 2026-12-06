import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

import { generateProject, initializeProject } from '@sdk-it/cli';
import type { OpenApiDefinition } from '@sdk-it/openapi';
import { workspaceDirectory } from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

const repoRoot = join(import.meta.dirname, '..', '..', '..', '..');
const cliBin = join(repoRoot, 'packages', 'cli', 'dist', 'bin.js');

/** The dependencies that @sdk-it/typescript writes into a generated package. */
async function generatedClientDependencies(): Promise<Record<string, string>> {
  await using directory = await new TemporaryFiles().directory(
    'sdk-it-generated-dependencies-',
  );
  await generate(
    { openapi: '3.1.0', info: { title: 'Empty', version: '1.0.0' }, paths: {} },
    {
      output: directory.path,
      name: 'Empty',
      packageName: '@acme/empty',
      readme: false,
      mode: 'full',
    },
  );
  return JSON.parse(readFileSync(join(directory.path, 'package.json'), 'utf8'))
    .dependencies;
}

function runCli(cwd: string, ...args: string[]) {
  return new Command(process.execPath, [cliBin, ...args], {
    cwd,
    env: process.env,
    clock: globalThis,
  }).run();
}

test('package exposes the sdk-it executable', () => {
  const manifest = JSON.parse(
    readFileSync(join(repoRoot, 'packages', 'cli', 'package.json'), 'utf8'),
  );

  assert.deepEqual(manifest.bin, { 'sdk-it': './dist/bin.js' });
});

test('help identifies sdk-it and exposes the nested generators', async () => {
  const rootHelp = await runCli(repoRoot, '--help');

  assert.equal(rootHelp.exitCode, 0, rootHelp.stderr);
  assert.match(rootHelp.stdout, /^Usage: sdk-it /);
  assert.match(
    rootHelp.stdout,
    /generate \[options\]\s+Generate SDKs from configuration or OpenAPI/,
  );

  const typescriptHelp = await runCli(
    repoRoot,
    'generate',
    'typescript',
    '--help',
  );

  assert.equal(typescriptHelp.exitCode, 0, typescriptHelp.stderr);
  assert.match(
    typescriptHelp.stdout,
    /^Usage: sdk-it generate typescript\|ts \[options\]/,
  );
  assert.match(typescriptHelp.stdout, /--spec <spec>/);
});

test('sdk-it generate typescript without --name fails and writes nothing', async () => {
  await using workspace = await new TemporaryFiles().directory(
    'sdk-it-unnamed-client-',
  );
  const spec = join(workspace.path, 'openapi.json');
  const output = join(workspace.path, 'client');
  writeFileSync(
    spec,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Unnamed', version: '1.0.0' },
      paths: {},
    }),
  );

  const result = await runCli(
    workspace.path,
    'generate',
    'typescript',
    '--spec',
    spec,
    '--output',
    output,
    '--package-name',
    '@acme/unnamed',
  );

  assert.notEqual(result.exitCode, 0);
  assert.match(
    result.stderr,
    /required option '-n, --name <name>' not specified/,
  );
  assert.equal(existsSync(output), false);
});

test('sdk-it generate typescript without --package-name fails and writes nothing', async () => {
  await using workspace = await new TemporaryFiles().directory(
    'sdk-it-unnamed-package-',
  );
  const spec = join(workspace.path, 'openapi.json');
  const output = join(workspace.path, 'client');
  writeFileSync(
    spec,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Demo', version: '1.0.0' },
      paths: {},
    }),
  );

  const result = await runCli(
    workspace.path,
    'generate',
    'typescript',
    '--spec',
    spec,
    '--output',
    output,
    '--name',
    'Demo',
  );

  assert.notEqual(result.exitCode, 0);
  assert.match(
    result.stderr,
    /required option '--package-name <name>' not specified/,
  );
  assert.equal(existsSync(output), false);
});

test('sdk-it generate typescript refuses a --name that does not become a TypeScript identifier, naming the value, and writes nothing', async () => {
  await using workspace = await new TemporaryFiles().directory(
    'sdk-it-invalid-client-name-',
  );
  const spec = join(workspace.path, 'openapi.json');
  const output = join(workspace.path, 'client');
  writeFileSync(
    spec,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Invalid', version: '1.0.0' },
      paths: {},
    }),
  );

  const result = await runCli(
    workspace.path,
    'generate',
    'typescript',
    '--spec',
    spec,
    '--output',
    output,
    '--name',
    '2024 api',
    '--package-name',
    '@acme/invalid',
  );

  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /"2024 api"/);
  assert.equal(existsSync(output), false);
});

/** The backend's OpenAPI definition for a test project's tsconfig. */
function definitionOf(tsconfig: string): OpenApiDefinition {
  return {
    tsconfig: pathToFileURL(tsconfig),
    document: { openapi: '3.1.0', info: { title: 'API', version: '1.0.0' } },
  };
}

async function createHonoWorkspace() {
  await using pending = new AsyncDisposableStack();
  const directory = pending.use(await workspaceDirectory('sdk-it-project-'));
  const workspace = directory.path;

  mkdirSync(join(workspace, 'src'));
  writeFileSync(
    join(workspace, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'esnext',
        moduleResolution: 'bundler',
        skipLibCheck: true,
        target: 'esnext',
      },
      include: ['src/**/*.ts'],
    }),
  );
  writeFileSync(
    join(workspace, 'src', 'index.ts'),
    `
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

const app = new Hono();

/** @openapi listBooks @tags books */
app.get(
  '/books',
  validate((payload) => ({
    author: {
      select: payload.query.author,
      against: z.string().optional(),
    },
  })),
  (context) => context.json([{ id: 'book-1', title: 'Type Systems' }]),
);
`,
  );

  pending.move();
  return {
    ...directory,
    output: join(workspace, '.sdk-it'),
    tsconfig: join(workspace, 'tsconfig.json'),
  };
}

async function createPrismaHonoWorkspace(
  options: { enumSchema?: boolean } = {},
) {
  const enumSchema = options.enumSchema ?? true;
  await using pending = new AsyncDisposableStack();
  const project = pending.use(await createHonoWorkspace());
  const generated = join(project.path, 'src', 'generated');
  mkdirSync(generated);
  writeFileSync(
    join(generated, 'client.d.ts'),
    `
export declare namespace Prisma {
  class Decimal {
    constructor(value: string);
  }
}

export declare const $Enums: {
  Status: {
    DRAFT: 'DRAFT';
    PUBLISHED: 'PUBLISHED';
  };
};

export type Product = {
  id: string;
  price: Prisma.Decimal;
};
`,
  );
  writeFileSync(
    join(generated, 'package.json'),
    JSON.stringify({ type: 'commonjs' }),
  );
  writeFileSync(
    join(generated, 'client.js'),
    `
exports.Prisma = {
  Decimal: class Decimal {
    constructor(value) {
      this.value = value;
    }
  },
};
exports.$Enums = {
  Status: {
    DRAFT: 'DRAFT',
    PUBLISHED: 'PUBLISHED',
  },
};
`,
  );
  writeFileSync(
    join(project.path, 'src', 'index.ts'),
    `
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';
import { Prisma as DbPrisma, type Product } from './generated/client.js';
${enumSchema ? "import { $Enums } from './generated/client.js';" : ''}

const app = new Hono();

/** @openapi listBooks @tags books */
app.get(
  '/books',
  validate((payload) => ({
    author: {
      select: payload.query.author,
      against: z.string().optional(),
    },
    ${
      enumSchema
        ? `status: {
      select: payload.query.status,
      against: z.enum($Enums.Status),
    },`
        : ''
    }
  })),
  (context) => {
    const product: Product = {
      id: 'product-1',
      price: new DbPrisma.Decimal('19.99'),
    };
    return context.json(product);
  },
);
`,
  );
  pending.move();
  return project;
}

test('importing @sdk-it/cli does not run the command-line interface', async (t) => {
  const result = await new Command(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import('@sdk-it/cli').then(({ defineConfig, generateProject }) => console.log(JSON.stringify({ defineConfig: typeof defineConfig, generateProject: typeof generateProject })))`,
    ],
    { cwd: process.cwd(), env: process.env, clock: globalThis },
  ).run({ signal: t.signal });

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(
    result.stdout.trim(),
    '{"defineConfig":"function","generateProject":"function"}',
  );
});

test('generateProject creates a client from a Hono TypeScript project', async () => {
  await using project = await createHonoWorkspace();
  const { output, tsconfig } = project;
  await generateProject({
    name: 'Books',
    packageName: '@acme/books-client',
    openapi: definitionOf(tsconfig),
    output,
  });

  const endpoint = readFileSync(join(output, 'src', 'api', 'books.ts'), 'utf8');
  assert.match(endpoint, /"GET \/books"/);
});

test('generated project client is directly importable by Node.js', async (t) => {
  await using project = await createHonoWorkspace();
  await using consumer = await new TemporaryFiles().directory(
    'sdk-it-client-consumer-',
  );
  const output = join(consumer.path, 'client');
  mkdirSync(join(consumer.path, 'node_modules', '@acme'), {
    recursive: true,
  });
  for (const dependency of ['fast-content-type-parse', 'zod']) {
    symlinkSync(
      join(repoRoot, 'node_modules', dependency),
      join(consumer.path, 'node_modules', dependency),
    );
  }
  await generateProject({
    name: 'Books',
    packageName: '@acme/books-client',
    openapi: definitionOf(project.tsconfig),
    output,
  });

  const manifest = JSON.parse(
    readFileSync(join(output, 'package.json'), 'utf8'),
  );
  assert.deepEqual(manifest.exports['.'], {
    types: './dist/index.d.ts',
    import: './dist/index.js',
    default: './dist/index.js',
  });

  symlinkSync(
    output,
    join(consumer.path, 'node_modules', '@acme', 'books-client'),
  );

  const result = await new Command(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import('@acme/books-client').then(({ createBooks }) => console.log(typeof createBooks))`,
    ],
    { cwd: consumer.path, env: process.env, clock: globalThis },
  ).run({ signal: t.signal });

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'function');
});

test('loadProjectConfig finds a typed config above the working directory and resolves its output beside it', async () => {
  await using project = await createHonoWorkspace();
  const { path: workspace } = project;
  writeFileSync(
    join(workspace, 'sdk-it.config.ts'),
    `
import { defineConfig } from '@sdk-it/cli';
import { defineOpenApi } from '@sdk-it/openapi';

export default defineConfig({
  openapi: defineOpenApi({
    tsconfig: new URL('./tsconfig.json', import.meta.url),
    document: { openapi: '3.1.0', info: { title: 'Books', version: '1.0.0' } },
  }),
  name: 'Books',
  packageName: '@acme/books-client',
});
`,
  );

  const cli = await import('@sdk-it/cli');
  const config = await cli.loadProjectConfig({
    cwd: join(workspace, 'src'),
  });

  assert.equal(
    config.openapi.tsconfig.href,
    pathToFileURL(join(workspace, 'tsconfig.json')).href,
  );
  assert.deepEqual(config.openapi.document, {
    openapi: '3.1.0',
    info: { title: 'Books', version: '1.0.0' },
  });
  assert.equal(config.name, 'Books');
  assert.equal(config.packageName, '@acme/books-client');
  assert.equal(config.output, join(workspace, '.sdk-it'));
});

test("loadProjectConfig rejects a config without the backend's OpenAPI definition, naming it", async () => {
  await using project = await createHonoWorkspace();
  const { path: workspace } = project;
  const configPath = join(workspace, 'sdk-it.config.ts');
  writeFileSync(
    configPath,
    `
export default { name: 'Books', packageName: '@acme/books-client', tsconfig: './tsconfig.json' };
`,
  );

  const cli = await import('@sdk-it/cli');
  await assert.rejects(
    cli.loadProjectConfig({ cwd: workspace }),
    (error: unknown) => {
      assert.ok(Error.isError(error));
      assert.ok(
        error.message.startsWith(`Expected ${configPath} to set \`openapi\``),
        error.message,
      );
      return true;
    },
  );
});

test('loadProjectConfig rejects a config without a client name', async () => {
  await using project = await createHonoWorkspace();
  const { path: workspace } = project;
  const configPath = join(workspace, 'sdk-it.config.ts');
  writeFileSync(
    configPath,
    `
export default {};
`,
  );

  const cli = await import('@sdk-it/cli');
  await assert.rejects(
    cli.loadProjectConfig({ cwd: workspace }),
    new Error(
      `Expected ${configPath} to set \`name\`, the name of the generated client (name: 'Books' exports createBooks).`,
    ),
  );
});

test('loadProjectConfig rejects a config without a package name', async () => {
  await using project = await createHonoWorkspace();
  const { path: workspace } = project;
  const configPath = join(workspace, 'sdk-it.config.ts');
  writeFileSync(
    configPath,
    `
export default { name: 'Books' };
`,
  );

  const cli = await import('@sdk-it/cli');
  await assert.rejects(
    cli.loadProjectConfig({ cwd: workspace }),
    new Error(
      `Expected ${configPath} to set \`packageName\`, the npm name of the generated client package (packageName: '@acme/books-client').`,
    ),
  );
});

test('loadProjectConfig rejects a client name that does not become a TypeScript identifier, naming the value', async () => {
  await using project = await createHonoWorkspace();
  const { path: workspace } = project;
  writeFileSync(
    join(workspace, 'sdk-it.config.ts'),
    `
export default {
  name: '2024 api',
  packageName: '@acme/books-client',
};
`,
  );

  const cli = await import('@sdk-it/cli');
  await assert.rejects(cli.loadProjectConfig({ cwd: workspace }), {
    name: 'TypeError',
    message: /"2024 api"/,
  });
});

test('sdk-it generate uses the project config through the CLI', async () => {
  await using project = await createHonoWorkspace();
  const { output, path: workspace } = project;
  writeFileSync(
    join(workspace, 'sdk-it.config.ts'),
    `
import { defineConfig } from '@sdk-it/cli';
import { defineOpenApi } from '@sdk-it/openapi';

export default defineConfig({
  openapi: defineOpenApi({
    tsconfig: new URL('./tsconfig.json', import.meta.url),
    document: { openapi: '3.1.0', info: { title: 'Books', version: '1.0.0' } },
  }),
  name: 'Books',
  packageName: '@acme/books-client',
});
`,
  );

  const result = await runCli(workspace, 'generate');

  assert.equal(result.exitCode, 0, result.stderr);
  const manifest = JSON.parse(
    readFileSync(join(output, 'package.json'), 'utf8'),
  );
  assert.equal(manifest.exports['.'].import, './dist/index.js');
});

test('sdk-it generate accepts an explicit TypeScript config path', async () => {
  await using project = await createHonoWorkspace();
  const { path: workspace } = project;
  writeFileSync(
    join(workspace, 'backend-client.config.ts'),
    `
import { defineConfig } from '@sdk-it/cli';
import { defineOpenApi } from '@sdk-it/openapi';

export default defineConfig({
  openapi: defineOpenApi({
    tsconfig: new URL('./tsconfig.json', import.meta.url),
    document: { openapi: '3.1.0', info: { title: 'Books', version: '1.0.0' } },
  }),
  name: 'Books',
  packageName: '@acme/books-client',
  output: './generated-client',
});
`,
  );

  const result = await runCli(
    workspace,
    'generate',
    '--config',
    'backend-client.config.ts',
  );

  assert.equal(result.exitCode, 0, result.stderr);
  const manifest = JSON.parse(
    readFileSync(join(workspace, 'generated-client', 'package.json'), 'utf8'),
  );
  assert.equal(manifest.name, '@acme/books-client');
  assert.equal(manifest.exports['.'].import, './dist/index.js');
});

test('sdk-it init --name --project initializes a nested backend client workspace', async (t) => {
  await using monorepo = await workspaceDirectory('sdk-it-monorepo-');
  const workspace = monorepo.path;
  const project = join(workspace, 'apps', 'api');
  mkdirSync(join(project, 'src'), { recursive: true });
  writeFileSync(
    join(project, 'tsconfig.app.json'),
    JSON.stringify(
      {
        compilerOptions: {
          module: 'esnext',
          moduleResolution: 'bundler',
          skipLibCheck: true,
          target: 'esnext',
        },
        include: ['src/**/*.ts'],
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(project, 'src', 'index.ts'),
    `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

const app = new Hono();

/** @openapi listBooks @tags books */
app.get(
  '/books',
  validate((payload) => ({
    author: {
      select: payload.query.author,
      against: z.string().optional(),
    },
  })),
  (context) => context.json([{ id: 'book-1', title: 'Type Systems' }]),
);
`,
  );
  writeFileSync(
    join(workspace, 'package.json'),
    JSON.stringify(
      {
        name: '@acme/platform',
        private: true,
        workspaces: ['apps/*'],
      },
      null,
      2,
    ),
  );
  writeFileSync(join(workspace, '.gitignore'), '.sdk-it/\n');
  const git = (...args: string[]) =>
    new Command('git', args, {
      cwd: workspace,
      env: process.env,
      clock: globalThis,
    }).run({ signal: t.signal });
  assert.equal((await git('init', '--quiet')).exitCode, 0);

  const result = await runCli(
    workspace,
    'init',
    '--name',
    'Api',
    '--project',
    './apps/api/tsconfig.app.json',
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(
    readFileSync(join(project, 'sdk-it.config.ts'), 'utf8'),
    `import { defineConfig } from '@sdk-it/cli';

import openapi from './openapi.ts';

export default defineConfig({
  openapi,
  name: 'Api',
  packageName: '@acme/api-client',
});
`,
  );
  assert.equal(
    readFileSync(join(project, 'openapi.ts'), 'utf8'),
    `import { defineOpenApi } from '@sdk-it/openapi';

export default defineOpenApi({
  tsconfig: new URL('./tsconfig.app.json', import.meta.url),
  document: {
    openapi: '3.1.0',
    info: { title: 'Api', version: '1.0.0' },
  },
});
`,
  );
  assert.equal(
    readFileSync(join(workspace, '.gitignore'), 'utf8'),
    `.sdk-it/
!apps/api/.sdk-it/
apps/api/.sdk-it/*
!apps/api/.sdk-it/package.json
`,
  );
  assert.equal(existsSync(join(project, '.gitignore')), false);
  assert.deepEqual(
    JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'))
      .workspaces,
    ['apps/*', 'apps/api/.sdk-it'],
  );
  const stubManifest = readFileSync(
    join(project, '.sdk-it', 'package.json'),
    'utf8',
  );
  assert.deepEqual(JSON.parse(stubManifest), {
    name: '@acme/api-client',
    version: '0.0.1',
    type: 'module',
    main: './dist/index.js',
    module: './dist/index.js',
    types: './dist/index.d.ts',
    publishConfig: { access: 'public' },
    exports: {
      './package.json': './package.json',
      '.': {
        types: './dist/index.d.ts',
        import: './dist/index.js',
        default: './dist/index.js',
      },
    },
    dependencies: await generatedClientDependencies(),
  });
  assert.equal(existsSync(join(workspace, 'sdk-it.config.ts')), false);
  writeFileSync(join(project, '.sdk-it', 'generated.ts'), 'generated');
  assert.equal(
    (await git('check-ignore', '--quiet', 'apps/api/.sdk-it/generated.ts'))
      .exitCode,
    0,
  );
  assert.equal(
    (await git('check-ignore', '--quiet', 'apps/api/.sdk-it/package.json'))
      .exitCode,
    1,
  );

  const generateResult = await runCli(
    workspace,
    'generate',
    '--config',
    'apps/api/sdk-it.config.ts',
  );
  assert.equal(generateResult.exitCode, 0, generateResult.stderr);
  assert.equal(
    readFileSync(join(project, '.sdk-it', 'package.json'), 'utf8'),
    stubManifest,
  );
  const sdk = await import(
    pathToFileURL(join(project, '.sdk-it', 'dist', 'index.js')).href
  );
  assert.equal(typeof sdk.createApi, 'function');
});

/**
 * A root backend project whose package.json is `manifest`, with a .gitignore.
 * `manifest` sets `workspaces`, so init stops there and leaves the repository's
 * own package.json alone.
 */
async function createRootProject(manifest: Record<string, unknown>) {
  await using pending = new AsyncDisposableStack();
  const project = pending.use(await createHonoWorkspace());
  writeFileSync(
    join(project.path, 'package.json'),
    JSON.stringify(manifest, null, 2),
  );
  writeFileSync(join(project.path, '.gitignore'), 'dist/\n');
  pending.move();
  return project;
}

function assertInitWroteNothing(workspace: string, manifest: unknown) {
  assert.equal(existsSync(join(workspace, 'sdk-it.config.ts')), false);
  assert.equal(existsSync(join(workspace, '.sdk-it')), false);
  assert.equal(readFileSync(join(workspace, '.gitignore'), 'utf8'), 'dist/\n');
  assert.deepEqual(
    JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8')),
    manifest,
  );
}

test('sdk-it init without --name fails naming the option and writes nothing', async () => {
  const manifest = { name: '@acme/api', private: true, workspaces: [] };
  await using project = await createRootProject(manifest);

  const result = await runCli(
    project.path,
    'init',
    '--project',
    './tsconfig.json',
  );

  assert.notEqual(result.exitCode, 0);
  assert.match(
    result.stderr,
    /required option '-n, --name <name>' not specified/,
  );
  assertInitWroteNothing(project.path, manifest);
});

test('sdk-it init refuses a --name that does not become a TypeScript identifier, naming the value, and writes nothing', async () => {
  const manifest = { name: '@acme/api', private: true, workspaces: [] };
  await using project = await createRootProject(manifest);

  const result = await runCli(
    project.path,
    'init',
    '--name',
    '2024Api',
    '--project',
    './tsconfig.json',
  );

  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /"2024Api"/);
  assertInitWroteNothing(project.path, manifest);
});

test('initializeProject names the client package of a root project after an unscoped workspace', async () => {
  await using project = await createRootProject({
    name: 'api',
    private: true,
    workspaces: [],
  });

  await initializeProject({
    cwd: project.path,
    tsconfig: project.tsconfig,
    name: 'Books',
  });

  assert.equal(
    readFileSync(join(project.path, 'sdk-it.config.ts'), 'utf8'),
    `import { defineConfig } from '@sdk-it/cli';

import openapi from './openapi.ts';

export default defineConfig({
  openapi,
  name: 'Books',
  packageName: 'api-client',
});
`,
  );
  assert.equal(
    JSON.parse(
      readFileSync(join(project.path, '.sdk-it', 'package.json'), 'utf8'),
    ).name,
    'api-client',
  );
});

test('initializeProject refuses a root project whose package.json has no name, and writes nothing', async () => {
  const manifest = { private: true, workspaces: [] };
  await using project = await createRootProject(manifest);
  const manifestPath = join(project.path, 'package.json');

  await assert.rejects(
    initializeProject({
      cwd: project.path,
      tsconfig: project.tsconfig,
      name: 'Books',
    }),
    new Error(
      `Expected ${manifestPath} to set \`name\`: the client package is named after it (name '@acme/api' gives '@acme/api-client').`,
    ),
  );
  assertInitWroteNothing(project.path, manifest);
});

test('generateProject detects a custom Prisma client and maps Decimal to string', async () => {
  await using project = await createPrismaHonoWorkspace();
  const { output, tsconfig } = project;
  await generateProject({
    name: 'Books',
    packageName: '@acme/books-client',
    openapi: definitionOf(tsconfig),
    output,
  });

  const generatedOutput = readFileSync(
    join(output, 'src', 'outputs', 'list-books.ts'),
    'utf8',
  );
  assert.match(generatedOutput, /'price': string/);
});

test('initializeProject preserves repository settings and is idempotent', async () => {
  await using project = await createHonoWorkspace();
  const { tsconfig, path: workspace } = project;
  writeFileSync(join(workspace, '.gitignore'), 'dist/\n');
  writeFileSync(
    join(workspace, 'package.json'),
    JSON.stringify(
      { name: '@acme/api', private: true, workspaces: ['packages/*'] },
      null,
      2,
    ),
  );

  const cli = await import('@sdk-it/cli');
  assert.equal(typeof cli.initializeProject, 'function');

  await cli.initializeProject({ cwd: workspace, tsconfig, name: 'Books' });
  await cli.initializeProject({ cwd: workspace, tsconfig, name: 'Books' });

  assert.equal(
    readFileSync(join(workspace, '.gitignore'), 'utf8'),
    'dist/\n!.sdk-it/\n.sdk-it/*\n!.sdk-it/package.json\n',
  );
  assert.deepEqual(
    JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'))
      .workspaces,
    ['packages/*', '.sdk-it'],
  );
  assert.equal(
    readFileSync(join(workspace, 'sdk-it.config.ts'), 'utf8'),
    `import { defineConfig } from '@sdk-it/cli';

import openapi from './openapi.ts';

export default defineConfig({
  openapi,
  name: 'Books',
  packageName: '@acme/api-client',
});
`,
  );
  assert.equal(existsSync(join(workspace, '.sdk-it', 'package.json')), true);
});

test('initializeProject validates package.json before modifying repository files', async () => {
  await using project = await createHonoWorkspace();
  const { tsconfig, path: workspace } = project;
  writeFileSync(join(workspace, '.gitignore'), 'dist/\n');
  writeFileSync(join(workspace, 'package.json'), '{ invalid json');

  await assert.rejects(
    initializeProject({ cwd: workspace, tsconfig, name: 'Books' }),
  );

  assert.equal(readFileSync(join(workspace, '.gitignore'), 'utf8'), 'dist/\n');
  assert.equal(existsSync(join(workspace, 'sdk-it.config.ts')), false);
});

test('initializeProject validates the tsconfig before modifying repository files', async () => {
  await using project = await createHonoWorkspace();
  const { tsconfig, path: workspace } = project;
  rmSync(tsconfig);
  writeFileSync(join(workspace, '.gitignore'), 'dist/\n');
  writeFileSync(
    join(workspace, 'package.json'),
    JSON.stringify({ name: 'api', private: true }, null, 2),
  );

  await assert.rejects(
    initializeProject({ cwd: workspace, tsconfig, name: 'Books' }),
    new Error(`Could not find a TypeScript project at ${tsconfig}.`),
  );

  assert.equal(readFileSync(join(workspace, '.gitignore'), 'utf8'), 'dist/\n');
  assert.deepEqual(
    JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8')),
    { name: 'api', private: true },
  );
  assert.equal(existsSync(join(workspace, 'sdk-it.config.ts')), false);
});

test('generateProject does not rewrite an unchanged client package', async () => {
  await using project = await createHonoWorkspace();
  const { output, tsconfig } = project;
  await generateProject({
    name: 'Books',
    packageName: '@acme/books-client',
    openapi: definitionOf(tsconfig),
    output,
  });
  const manifest = join(output, 'package.json');
  const firstModifiedAt = statSync(manifest).mtimeMs;

  await setTimeout(25);
  await generateProject({
    name: 'Books',
    packageName: '@acme/books-client',
    openapi: definitionOf(tsconfig),
    output,
  });

  assert.equal(statSync(manifest).mtimeMs, firstModifiedAt);

  const runtimeEntry = join(output, 'dist', 'api', 'books.js');
  rmSync(runtimeEntry);
  await generateProject({
    name: 'Books',
    packageName: '@acme/books-client',
    openapi: definitionOf(tsconfig),
    output,
  });
  assert.equal(existsSync(runtimeEntry), true);
});

test('generateProject synchronizes generated package metadata on regeneration', async () => {
  await using project = await createHonoWorkspace();
  const { output, tsconfig } = project;
  await generateProject({
    name: 'Books',
    openapi: definitionOf(tsconfig),
    output,
    packageName: '@example/first-client',
  });

  const manifestPath = join(output, 'package.json');
  const staleManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  staleManifest.dependencies = {};
  writeFileSync(manifestPath, `${JSON.stringify(staleManifest, null, 2)}\n`);

  await generateProject({
    name: 'Books',
    openapi: definitionOf(tsconfig),
    output,
    packageName: '@example/second-client',
  });

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.name, '@example/second-client');
  assert.deepEqual(manifest.dependencies, await generatedClientDependencies());
});

test('generateProject regenerates the client when its name changes', async () => {
  await using project = await createHonoWorkspace();
  const { output, tsconfig } = project;
  await generateProject({
    name: 'Books',
    packageName: '@acme/books-client',
    openapi: definitionOf(tsconfig),
    output,
  });

  await generateProject({
    name: 'Library',
    packageName: '@acme/books-client',
    openapi: definitionOf(tsconfig),
    output,
  });

  const sdk = await import(
    pathToFileURL(join(output, 'dist', 'index.js')).href
  );
  assert.equal(typeof sdk.createLibrary, 'function');
  assert.equal(sdk.createBooks, undefined);
});

test('generateProject rejects a generated client that does not compile and does not cache it', async () => {
  await using project = await createHonoWorkspace();
  const { tsconfig } = project;
  await using outputDirectory = await new TemporaryFiles().directory(
    'sdk-it-unresolvable-output-',
  );
  const output = outputDirectory.path;
  await assert.rejects(
    generateProject({
      name: 'Books',
      packageName: '@acme/books-client',
      openapi: definitionOf(tsconfig),
      output,
    }),
    (error: Error) => {
      assert.match(error.message, /^Failed to compile generated client:/);
      assert.match(error.message, /TS2307/);
      const headers =
        stripVTControlCharacters(error.message).match(/^.*error TS\d+:.*$/gm) ??
        [];
      assert.deepEqual(headers, [...new Set(headers)]);
      return true;
    },
  );
  assert.equal(existsSync(join(output, '.project-hash')), false);
  assert.equal(existsSync(join(output, 'dist')), false);
});

test('sdk-it generate exits non-zero when the generated client does not compile', async () => {
  await using project = await createHonoWorkspace();
  const { path: workspace } = project;
  await using outputDirectory = await new TemporaryFiles().directory(
    'sdk-it-unresolvable-output-',
  );
  const output = outputDirectory.path;
  writeFileSync(
    join(workspace, 'sdk-it.config.ts'),
    `
import { defineConfig } from '@sdk-it/cli';
import { defineOpenApi } from '@sdk-it/openapi';

export default defineConfig({
  openapi: defineOpenApi({
    tsconfig: new URL('./tsconfig.json', import.meta.url),
    document: { openapi: '3.1.0', info: { title: 'Books', version: '1.0.0' } },
  }),
  name: 'Books',
  packageName: '@acme/books-client',
  output: ${JSON.stringify(output)},
});
`,
  );

  const result = await runCli(workspace, 'generate');

  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /Failed to compile generated client:/);
  assert.match(result.stderr, /TS2307/);
  assert.doesNotMatch(result.stdout, /Client generated successfully!/);
});
