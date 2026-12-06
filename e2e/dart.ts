import { Command, ExitError, StartError } from '@zukhruf/process';
import { DockerTestbed } from '@zukhruf/testing/docker';
import { rmSync } from 'fs';
import { readFile, readdir, writeFile } from 'fs/promises';
import { styleText } from 'node:util';
import { join, relative, resolve, sep } from 'path';

const localDart = await new Command('dart', ['--version'], {
  env: process.env,
  clock: globalThis,
})
  .run()
  .then(
    (end) => end.exitCode === 0,
    (error: unknown) => {
      if (error instanceof StartError) return false;
      throw error;
    },
  );

/**
 * Runs `script` (Dart SDK commands for sh) in `directory`: with the local SDK,
 * or in the dart:stable image on the engine that the environment selects when
 * none is installed. The engine can be on another machine, such as an ssh://
 * context, so the directory is copied into the container, never bind-mounted.
 */
async function dart(title: string, directory: string, script: string) {
  if (localDart) {
    await runCommand(title, 'sh', ['-c', script], directory);
    return;
  }
  const testbed = new DockerTestbed({ environment: process.env });
  await using container = await testbed.start({
    Image: 'dart:stable',
    Cmd: ['sleep', 'infinity'],
    // The analyzer peaked at 5.1 GiB on the AppStoreConnect SDK (cgroup
    // memory.peak, dart:stable, 2026-12-02); at the testbed's 1 GiB default
    // the analysis server crashes.
    HostConfig: { Memory: 8 * 1024 ** 3 },
  });
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  await container.writeFiles(
    await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const path = join(entry.parentPath, entry.name);
          return {
            path: `/app/${relative(directory, path).replaceAll(sep, '/')}`,
            data: await readFile(path),
          };
        }),
    ),
  );
  console.log('\n' + styleText(['bgBlue', 'white', 'bold'], ` ${title} `));
  const run = await container.exec({
    Cmd: ['sh', '-c', script],
    WorkingDir: '/app',
  });
  process.stdout.write(run.output);
  if (run.exitCode !== 0) {
    throw new Error(`${title} exited with ${run.exitCode}`);
  }
}

async function runCommand(
  title: string,
  file: string,
  args: readonly string[],
  cwd: string,
) {
  const width = process.stdout.columns || 80;
  const divider = '='.repeat(width);

  // Print header
  console.log('\n' + styleText('blue', divider));
  console.log(styleText(['bgBlue', 'white', 'bold'], ` ${title} `));
  console.log(styleText('blue', divider) + '\n');

  console.log(
    styleText('dim', `$ ${[file, ...args].join(' ')}`),
    `with`,
    styleText('dim', `NODE_OPTIONS: `),
  );

  // Run the command and let errors propagate naturally
  const child = await new Command(file, args, {
    cwd,
    env: { ...process.env, NODE_OPTIONS: '', NODE_NO_WARNINGS: '1' },
    clock: globalThis,
  }).start({ stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' });
  const end = await child.ended;
  if (end.exitCode !== 0) throw new ExitError(title, end);

  // Show success message if execution completes
  console.log(
    '\n' + styleText('green', `✓ ${title} completed successfully`) + '\n',
  );
}

const specs = [
  {
    name: 'AppStoreConnect',
    spec: 'https://raw.githubusercontent.com/EvanBacon/App-Store-Connect-OpenAPI-Spec/refs/heads/main/specs/latest.json',
    flags: [],
  },
  {
    name: 'openstatus',
    spec: 'https://api.openstatus.dev/v1/openapi',
    flags: [],
  },
  {
    name: 'Box',
    spec: 'https://raw.githubusercontent.com/box/box-openapi/refs/heads/main/openapi.json',
    flags: [],
  },
  {
    name: 'openai',
    spec: 'https://raw.githubusercontent.com/openai/openai-openapi/refs/heads/main/openapi.yaml',
    flags: [],
  },
  {
    name: 'oto',
    spec: join(process.cwd(), '.specs', 'oto.json'),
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
    name: 'OpenAPIWithRecursiveSchemas',
    spec: join(process.cwd(), '.specs', 'problem.json'),
  },
  {
    spec: 'https://raw.githubusercontent.com/MaximilianKoestler/hcloud-openapi/refs/heads/main/openapi/hcloud.json',
    name: 'hetzner',
    flags: [],
  },
  {
    spec: 'https://raw.githubusercontent.com/figma/rest-api-spec/refs/heads/main/openapi/openapi.yaml',
    name: 'figma',
    flags: [],
  },
  {
    name: 'spotify',
    spec: 'https://developer.spotify.com/reference/web-api/open-api-schema.yaml',
    flags: [],
  },
  {
    name: 'Turso',
    spec: 'https://raw.githubusercontent.com/tursodatabase/turso-docs/refs/heads/main/api-reference/openapi.json',
    flags: [],
  },
  {
    spec: 'https://raw.githubusercontent.com/discord/discord-api-spec/refs/heads/main/specs/openapi.json',
    name: 'discord',
    flags: [],
  },
];

for (const { spec, name, flags } of specs) {
  console.log('\n' + styleText('magenta', '='.repeat(80)));
  console.log(
    styleText(['magenta', 'bold'], `RUNNING TEST SUITE FOR: ${spec}`),
  );
  console.log(styleText('magenta', '='.repeat(80)) + '\n');

  const cliPath = join(process.cwd(), 'packages', 'cli', 'src', 'bin.ts');

  const sdkOutput = resolve(`./.client-dart-${name}`);
  rmSync(sdkOutput, { recursive: true, force: true });
  const sdkFlags = [
    '-s',
    spec,
    '-o',
    sdkOutput,
    '--name',
    name,
    // The CLI runs `dart format` on this machine by default, which may have
    // no Dart SDK; the SDK run below formats the code where the SDK is.
    '--formatter',
    'true',
    ...(flags ?? []),
  ];

  // Generate SDK
  await runCommand(
    `GENERATING SDK: ${name}`,
    'node',
    [cliPath, 'dart', ...sdkFlags],
    process.cwd(),
  );
  // main.dart imports the package, so running it compiles what it reaches.
  await writeFile(
    join(sdkOutput, 'main.dart'),
    `import './lib/package.dart';\n\nvoid main() {\n  print('Hello, ${name}!');\n}\n`,
  );
  // One SDK run: format checks that the generated code parses, pub get
  // resolves packages into this run's pub cache, analyze checks every file,
  // not only what main.dart reaches; its warnings stay non-fatal until
  // generated files stop importing unused libraries.
  await dart(
    `FORMATTING, ANALYZING AND RUNNING: ${name}`,
    sdkOutput,
    'dart format lib && dart pub get && dart analyze --no-fatal-warnings lib && dart run main.dart',
  );
}

const width = process.stdout.columns || 80;
const divider = '='.repeat(width);
console.log('\n' + styleText('blue', divider));
console.log(
  styleText(['bgGreen', 'white', 'bold'], ` ALL TESTS COMPLETED SUCCESSFULLY `),
);
