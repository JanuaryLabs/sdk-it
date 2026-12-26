import { ErrGroup } from '@zukhruf/async';
import { Command, StartError } from '@zukhruf/process';
import { mkdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { parseArgs, styleText } from 'node:util';

import { workspaceDirectory } from '@sdk-it/testing';
import { clientName } from '@sdk-it/typescript';

interface Failure {
  spec: string;
  step: string;
}

/**
 * Runs one step to its end and prints its output as one block, so the steps
 * of specs that run at once do not interleave. Returns whether it passed.
 */
async function runCommand(
  title: string,
  file: string,
  args: readonly string[],
  signal: AbortSignal,
  memory?: number,
) {
  const width = process.stdout.columns || 80;
  const divider = '='.repeat(width);
  const flags = memory === undefined ? [] : [`--max-old-space-size=${memory}`];

  const started = performance.now();
  const elapsed = () => `${((performance.now() - started) / 1000).toFixed(1)}s`;
  const command = new Command(file, args, {
    env: {
      ...process.env,
      NODE_OPTIONS: flags.join(' '),
      NODE_NO_WARNINGS: '1',
    },
    clock: globalThis,
  });
  let succeeded: boolean;
  let output: string;
  try {
    const run = await command.run({ signal });
    succeeded = run.exitCode === 0;
    output = run.output;
  } catch (error) {
    // A command that cannot start is a failed step, as the shell's exit 127 was.
    if (!(error instanceof StartError)) throw error;
    succeeded = false;
    output = `${error.message} ${String(error.cause)}\n`;
  }
  console.log(
    [
      '\n' + styleText('blue', divider),
      styleText(['bgBlue', 'white', 'bold'], ` ${title} `),
      styleText('blue', divider) + '\n',
      `${styleText('dim', `$ ${[file, ...args].join(' ')}`)} with ${styleText('dim', `NODE_OPTIONS: ${flags.join(' ')}`)}`,
      output,
      succeeded
        ? styleText(
            'green',
            `✓ ${title} completed successfully in ${elapsed()}`,
          )
        : styleText('red', `✗ ${title} failed after ${elapsed()}`),
    ].join('\n') + '\n',
  );
  return succeeded;
}

// invoke TS compiler script via Node for cross‑platform compatibility
const tscScript = join('node_modules', '@typescript', 'native', 'bin', 'tsc');

async function importSpecInEveryHost(
  name: string,
  spec: string,
  dir: string,
  step: (
    title: string,
    file: string,
    args: readonly string[],
    memory?: number,
  ) => Promise<boolean>,
) {
  await mkdir(dir);
  const extension = /\.ya?ml$/.test(new URL(spec).pathname)
    ? '.openapi.yaml'
    : '.openapi';
  const document = `${name}${extension}`;
  const downloaded = await step(`DOWNLOADING SPEC: ${name}`, 'curl', [
    '-fsSL',
    '-o',
    join(dir, document),
    spec,
  ]);
  if (!downloaded) {
    return;
  }

  const client = clientName(name);
  await writeFile(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      },
      contentMappers: [{ package: '@sdk-it/content-mapper' }],
      include: ['main.ts'],
    }),
  );
  await writeFile(
    join(dir, 'main.ts'),
    `import { create${client}, type ${client}Endpoints } from './${document}';

export type Keys = keyof ${client}Endpoints;

if (typeof create${client} !== 'function') {
  throw new TypeError('create${client} is not a function');
}
`,
  );
  await writeFile(
    join(dir, 'build.mjs'),
    `import sdkIt from '@sdk-it/vite';
import { build } from 'vite';

await build({
  configFile: false,
  root: import.meta.dirname,
  logLevel: 'warn',
  plugins: [sdkIt.imports()],
  build: { ssr: 'main.ts', outDir: 'dist', emptyOutDir: true },
});
await import(new URL('dist/main.js', import.meta.url).href);
`,
  );

  await step(
    `IMPORT TYPES (tsc + content mapper): ${name}`,
    'node',
    [tscScript, '-p', dir, '--runExternalCode', '--pretty', 'false'],
    8096,
  );
  await step(`IMPORT NODE (--import register): ${name}`, 'node', [
    '--import',
    '@sdk-it/content-mapper/register',
    join(dir, 'main.ts'),
  ]);
  await step(`IMPORT VITE (sdkIt.imports() build): ${name}`, 'node', [
    join(dir, 'build.mjs'),
  ]);
}

const specs = [
  // {
  //   spec: 'https://api.infobip.com/platform/1/openapi/whatsapp',
  //   name: 'infobip',
  //   flags: [],
  // },
  {
    spec: 'https://raw.githubusercontent.com/MaximilianKoestler/hcloud-openapi/refs/heads/main/openapi/hcloud.json',
    name: 'hetzner',
    flags: [],
  },
  {
    spec: 'https://raw.githubusercontent.com/discord/discord-api-spec/refs/heads/main/specs/openapi.json',
    name: 'discord',
    flags: [],
  },
  {
    name: 'AppStoreConnect',
    spec: 'https://raw.githubusercontent.com/EvanBacon/App-Store-Connect-OpenAPI-Spec/refs/heads/main/specs/latest.json',
    flags: [],
  },
  {
    spec: 'https://docs.machines.dev/openapi.json',
    name: 'FlyMachines',
    flags: [],
  },
  {
    name: 'Box',
    spec: 'https://raw.githubusercontent.com/box/box-openapi/refs/heads/main/openapi.json',
    flags: [],
  },
  {
    name: 'Turso',
    spec: 'https://raw.githubusercontent.com/tursodatabase/turso-docs/refs/heads/main/api-reference/openapi.json',
    flags: [],
  },
  {
    name: 'openstatus',
    spec: 'https://api.openstatus.dev/openapi.yaml',
    flags: [],
  },
  {
    name: 'Serverize',
    spec: 'https://raw.githubusercontent.com/JanuaryLabs/serverize/refs/heads/main/openapi.json',
    flags: [],
  },
  {
    name: 'UploadThings',
    spec: 'https://api.uploadthing.com/openapi-spec.json',
    flags: [],
  },
  {
    name: 'spotify',
    spec: 'https://developer.spotify.com/reference/web-api/open-api-schema.yaml',
    flags: [],
  },
  {
    spec: 'https://raw.githubusercontent.com/figma/rest-api-spec/refs/heads/main/openapi/openapi.yaml',
    name: 'figma',
    flags: [],
  },
];

const [nameArgument] = parseArgs({ allowPositionals: true }).positionals;
const filterName = nameArgument === '' ? undefined : nameArgument;
const filtered =
  filterName === undefined
    ? specs
    : specs.filter((s) => s.name.toLowerCase() === filterName.toLowerCase());

if (filterName !== undefined && filtered.length === 0) {
  console.log(styleText('red', `No spec found matching "${filterName}"`));
  console.log(
    styleText('dim', `Available: ${specs.map((s) => s.name).join(', ')}`),
  );
  process.exit(1);
}

if (filterName !== undefined) {
  console.log(
    styleText(
      'cyan',
      `Running only: ${filtered.map((s) => s.name).join(', ')}\n`,
    ),
  );
}

const cliPath = join(process.cwd(), 'packages', 'cli', 'src', 'bin.ts');

/**
 * Runs the steps of one spec in order, in a workspace directory of its own,
 * which its disposal removes, so specs and runs at once share no folder.
 */
async function runSpec(
  { spec, name, flags }: (typeof specs)[number],
  signal: AbortSignal,
): Promise<Failure[]> {
  await using workspace = await workspaceDirectory(`e2e-${name}-`);
  const failures: Failure[] = [];
  const step = async (
    title: string,
    file: string,
    args: readonly string[],
    memory?: number,
  ) => {
    const succeeded = await runCommand(title, file, args, signal, memory);
    if (!succeeded) failures.push({ spec: name, step: title });
    return succeeded;
  };

  const sdkOutput = join(workspace.path, 'client');
  const sdkFlags = [
    '-s',
    spec,
    '-o',
    sdkOutput,
    '--name',
    name,
    '--package-name',
    `@e2e/${name.toLowerCase()}`,
    '--mode',
    'full',
    '--no-install',
    '--no-default-formatter',
    ...flags,
  ];
  const tsc = [tscScript, '-p', join(sdkOutput, 'tsconfig.json')];

  await step(`GENERATING SDK: ${name}`, 'node', [
    cliPath,
    'typescript',
    ...sdkFlags,
  ]);
  await step(`TYPE CHECKING: ${name}`, 'node', tsc, 8096);
  await step(`TESTING WITH BUN RUNTIME: ${name}`, 'bun', [
    join(sdkOutput, 'src', 'index.ts'),
  ]);
  await step(`TESTING WITH NODE RUNTIME: ${name}`, 'node', [
    join(sdkOutput, 'src', 'index.ts'),
  ]);
  await step(
    `TYPE CHECKING WITH DOM LIB: ${name}`,
    'node',
    [...tsc, '--lib', 'ES2024,DOM', '--skipLibCheck'],
    8096,
  );
  await importSpecInEveryHost(name, spec, join(workspace.path, 'import'), step);
  return failures;
}

// Each spec runs in its own folder, so the specs run at once, as many as the
// machine has cores: each step is a CPU-bound child process.
const failures = (
  await ErrGroup.map(
    filtered,
    { limit: availableParallelism(), signal: undefined },
    runSpec,
  )
).flat();

const width = process.stdout.columns || 80;
const divider = '='.repeat(width);

if (failures.length > 0) {
  console.log('\n' + styleText('red', divider));
  console.log(
    styleText(['bgRed', 'white', 'bold'], ` ${failures.length} FAILURE(S) `),
  );
  console.log(styleText('red', divider));
  for (const { spec, step } of failures) {
    console.log(styleText('red', `  ✗ [${spec}] ${step}`));
  }
  console.log();
  process.exit(1);
} else {
  console.log('\n' + styleText('blue', divider));
  console.log(
    styleText(
      ['bgGreen', 'white', 'bold'],
      ` ALL TESTS COMPLETED SUCCESSFULLY `,
    ),
  );
}
