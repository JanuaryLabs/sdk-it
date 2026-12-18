import { TemporaryFiles } from '@zukhruf/fs';
import { Command, Option } from 'commander';
import { publish } from 'libnpmpublish';
import { execFileSync, execSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OpenAPIObject } from 'openapi3-ts/oas31';
import getAuthToken from 'registry-auth-token';

import { writeFiles } from '@sdk-it/core/file-system.js';
import { loadSpec } from '@sdk-it/spec';
import { generate } from '@sdk-it/typescript';

import {
  formatterArgument,
  formatterOf,
  outputOption,
  parseDotConfig,
  parsePagination,
  runFormatter,
  specOption,
} from '../options.ts';
import type { TypeScriptOptions } from '../types.ts';

type Options = Omit<TypeScriptOptions, 'pagination'> & {
  output: string;
  pagination?: TypeScriptOptions['pagination'] | string;
};

const typescript: Command = new Command('typescript')
  .alias('ts')
  .description('Generate TypeScript SDK')
  .addOption(specOption.makeOptionMandatory(true))
  .addOption(outputOption.makeOptionMandatory(false))
  .option(
    '--useTsExtension [value]',
    'Use .ts extension for generated files',
    (value) => (value === 'false' ? false : true),
    true,
  )
  .option(
    '-m, --mode <mode>',
    'full: generate a full project including package.json and tsconfig.json. useful for monorepo/workspaces minimal: generate only the client sdk',
  )
  .requiredOption('-n, --name <name>', 'Name of the generated client')
  .requiredOption('--package-name <name>', 'npm name of the generated package')
  .option(
    '--install',
    'Install dependencies using npm (only in full mode)',
    true,
  )
  .option(
    '--readme <readme>',
    'Generate a README file',
    (value) => (value === 'false' ? false : true),
    true,
  )
  .option('--no-default-formatter', 'Do not use the default formatter')
  .option('--no-install', 'Do not install dependencies')
  .option('-v, --verbose', 'Verbose output', false)
  .option(
    '--pagination <pagination>',
    'Configure pagination (e.g., "false", "true", "guess=false")',
    'true',
  )
  .addOption(
    new Option(
      '--publish <publish>',
      'Publish the SDK to a package registry (npm, github, or a custom registry)',
    )
      .hideHelp(true)
      .makeOptionMandatory(false),
  )
  .addArgument(formatterArgument)
  .action(async (formatter: string[], options: Options) => {
    const command = formatterOf(formatter);
    await runTypescript(
      { ...options, ...(command === undefined ? {} : { formatter: command }) },
      process.env.NPM_TOKEN,
    );
  });

export default typescript;

async function runTypescript(options: Options, npmToken: string | undefined) {
  if (!options.publish && !options.output) {
    throw new Error('Error: --publish or --output option is required.');
  }
  const { spec } = await loadSpec(options.spec);

  if (options.output) {
    await emitLocal(spec, {
      ...options,
      output: options.output,
    });
  }
  if (options.publish) {
    await emitRemote(
      spec,
      {
        ...options,
        publish: options.publish,
      },
      npmToken,
    );
  }
}

async function emitLocal(spec: OpenAPIObject, options: Options) {
  const pagination =
    typeof options.pagination === 'string'
      ? parsePagination(parseDotConfig(options.pagination))
      : options.pagination;
  await generate(spec, {
    writer: writeFiles,
    output: options.output,
    mode: options.mode || 'minimal',
    name: options.name,
    packageName: options.packageName,
    ...(pagination === undefined ? {} : { pagination }),
    ...(options.readme === undefined ? {} : { readme: options.readme }),
    ...(options.useTsExtension === undefined
      ? {}
      : { useTsExtension: options.useTsExtension }),
    formatCode: ({ env, output }) => {
      if (options.formatter) {
        runFormatter(options.formatter, output, env);
      } else if (options.defaultFormatter) {
        execFileSync('npx', ['-y', 'prettier', output, '--write'], {
          env: { ...env, SDK_IT_OUTPUT: output },
          stdio: options.verbose ? 'inherit' : ['ignore', 'ignore', 'pipe'],
        });
      }
    },
  });

  // Install dependencies if in full mode and install option is enabled
  if (options.install && options.mode === 'full') {
    console.log('Installing dependencies...');
    execSync('npm install', {
      cwd: options.output,
      stdio: options.verbose ? 'inherit' : 'pipe',
    });
  }
}

async function emitRemote(
  spec: OpenAPIObject,
  options: Options & { publish: string },
  npmToken: string | undefined,
) {
  let registry = options.publish;
  if (options.publish === 'npm') {
    registry = 'https://registry.npmjs.org/';
  } else if (options.publish === 'github') {
    registry = 'https://npm.pkg.github.com/';
  }

  console.log('Publishing to registry:', registry);
  await using folder = await new TemporaryFiles().directory('sdk-it-publish-');
  const { path } = folder;
  await emitLocal(spec, {
    ...options,
    output: path,
    install: false,
    mode: 'full',
  });
  const manifest = JSON.parse(
    await readFile(join(path, 'package.json'), 'utf-8'),
  );
  const registryUrl = new URL(registry);
  const npmrc = npmToken
    ? {
        npmrc: {
          registry,
          [`//${registryUrl.hostname}:_authToken`]: npmToken,
        },
      }
    : registry;
  const auth = getAuthToken(npmrc);
  if (!auth || !auth.token) {
    throw new Error(
      'No npm auth token found in .npmrc or environment. please provide NPM_TOKEN.',
    );
  }
  const packResult = execSync('npm pack --pack-destination .', { cwd: path });
  const [tgzName] = packResult.toString().trim().split('\n');
  if (tgzName === undefined) {
    throw new Error(`npm pack in ${path} printed no tarball name.`);
  }
  await publish(manifest, await readFile(join(path, tgzName)), {
    registry,
    defaultTag: 'latest',
    access: 'public',
    forceAuth: {
      token: auth.token,
    },
    strictSSL: true,
    preferOnline: true,
  });
}
