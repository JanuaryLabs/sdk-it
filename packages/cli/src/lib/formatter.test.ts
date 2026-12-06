import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { Command } from '@zukhruf/process';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import manifest from '@sdk-it/cli/package.json' with { type: 'json' };

void test.each(
  [
    {
      name: 'TypeScript minimal',
      language: 'typescript',
      options: [
        '--package-name',
        '@acme/formatter',
        '--mode',
        'minimal',
        '--no-default-formatter',
        '--readme',
        'false',
      ],
      formattedDirectory: '.',
      installs: false,
    },
    {
      name: 'TypeScript full',
      language: 'typescript',
      options: [
        '--package-name',
        '@acme/formatter',
        '--mode',
        'full',
        '--no-default-formatter',
        '--readme',
        'false',
      ],
      formattedDirectory: 'src',
      installs: true,
    },
    {
      name: 'Python',
      language: 'python',
      options: [],
      formattedDirectory: '.',
      installs: false,
    },
    {
      name: 'Dart',
      language: 'dart',
      options: [],
      formattedDirectory: 'lib',
      installs: false,
    },
  ] as const,
  (generator) =>
    test.each([0, 7, 'missing'] as const, (exitCode) =>
      test(`${generator.name} CLI handles custom formatter result ${exitCode}`, async (t) => {
        await using workspace = await new TemporaryFiles().directory(
          'sdk-it-formatter-',
        );
        const spec = join(workspace.path, 'openapi.json');
        const output = join(workspace.path, 'client');
        // A space in the path: the formatter is an argv, never a string to split.
        const formatter = join(workspace.path, 'my formatter', 'formatter.mjs');
        await mkdir(dirname(formatter));
        await writeFile(
          spec,
          JSON.stringify({
            openapi: '3.1.0',
            info: { title: 'Formatter', version: '1.0.0' },
            paths: {
              '/ping': {
                get: {
                  operationId: 'ping',
                  responses: {
                    '200': {
                      description: 'Pong',
                      content: {
                        'application/json': { schema: { type: 'string' } },
                      },
                    },
                  },
                },
              },
            },
          }),
        );
        await writeFile(
          formatter,
          `
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
await setTimeout(150);
await writeFile(join(process.env.SDK_IT_OUTPUT, 'formatted.txt'), 'formatted');
if (${JSON.stringify(exitCode)}) console.error('formatter rejected the generated code');
process.exitCode = ${JSON.stringify(exitCode)};
`,
        );
        // The installer is an external command fixture: no registry or network access.
        await writeFile(
          join(workspace.path, 'npm'),
          `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
writeFileSync('installed.txt', readFileSync('src/formatted.txt', 'utf8'));
`,
          { mode: 0o755 },
        );

        const result = await new Command(
          process.execPath,
          [
            fileURLToPath(
              new URL(
                manifest.bin['sdk-it'],
                import.meta.resolve('@sdk-it/cli/package.json'),
              ),
            ),
            'generate',
            generator.language,
            '--name',
            'Formatter',
            '--spec',
            spec,
            '--output',
            output,
            ...generator.options,
            '--',
            ...(exitCode === 'missing'
              ? [join(workspace.path, 'missing-formatter')]
              : [process.execPath, formatter]),
          ],
          {
            cwd: workspace.path,
            env: {
              ...process.env,
              PATH: `${workspace.path}${delimiter}${process.env.PATH}`,
            },
            clock: globalThis,
          },
        ).run({ signal: t.signal });

        assert.equal(result.signal, undefined);
        if (exitCode === 0) {
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(
            await readFile(
              join(output, generator.formattedDirectory, 'formatted.txt'),
              'utf8',
            ),
            'formatted',
          );
          if (generator.installs)
            assert.equal(
              await readFile(join(output, 'installed.txt'), 'utf8'),
              'formatted',
            );
        } else {
          assert.notEqual(
            result.exitCode,
            0,
            'formatter failure must fail generation',
          );
          assert.match(
            result.stderr,
            exitCode === 'missing'
              ? /ENOENT/
              : /formatter rejected the generated code/,
          );
          if (exitCode === 'missing')
            assert.match(result.stderr, /missing-formatter/);
          await assert.rejects(readFile(join(output, 'installed.txt')), {
            code: 'ENOENT',
          });
        }
      }),
    ),
);
