import { TemporaryFiles } from '@zukhruf/fs';
import { DockerTestbed } from '@zukhruf/testing/docker';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import type { OpenAPIObject } from 'openapi3-ts/oas31';

import { generate } from '@sdk-it/dart';

const localDart = spawnSync('dart', ['--version']).status === 0;

/**
 * Runs `script` with the Dart SDK in `directory`: the local SDK, or the
 * dart:stable image on the engine that the environment selects. The engine can
 * be on another machine, such as an ssh:// context, so the directory is copied
 * into the container, never bind-mounted.
 */
async function dart(directory: string, script: string) {
  if (localDart) {
    const run = spawnSync('sh', ['-c', script], {
      cwd: directory,
      encoding: 'utf8',
    });
    return { exitCode: run.status, stdout: run.stdout, stderr: run.stderr };
  }
  const testbed = new DockerTestbed({ environment: process.env });
  await using container = await testbed.start({
    Image: 'dart:stable',
    Cmd: ['sleep', 'infinity'],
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
  return await container.exec({
    Cmd: ['sh', '-c', script],
    WorkingDir: '/app',
  });
}

const spec: OpenAPIObject = {
  openapi: '3.1.0',
  info: { title: 'Releases', version: '1.0.0' },
  components: {
    schemas: {
      Channel: {
        oneOf: [
          { type: 'string', const: 'dev' },
          { type: 'string', const: 'preview' },
          { type: 'string', format: 'uri' },
          { type: 'number' },
          { type: 'string' },
          { type: 'array', items: { type: 'string' } },
        ],
      },
    },
  },
  paths: {
    '/channel': {
      get: {
        operationId: 'getChannel',
        tags: ['releases'],
        responses: {
          '200': {
            description: 'The channel',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Channel' },
              },
            },
          },
          '412': { description: 'Precondition failed' },
        },
      },
    },
  },
};

void test('a generated Dart SDK analyzes without errors and decodes every variant of a oneOf: string literals, a uri, a number, plain text and a list', async () => {
  await using workspace = await new TemporaryFiles().directory(
    'sdk-it-dart-one-of-',
  );
  await generate(spec, {
    output: workspace.path,
    name: 'Shapes',
    mode: 'full',
  });
  await writeFile(
    join(workspace.path, 'main.dart'),
    `import 'dart:convert';

import './lib/package.dart';

void main() {
  // Decoded the way a response body is, so a list is a List<dynamic>.
  final values = jsonDecode('["dev", "preview", "https://example.com/feed", "nightly", 3.5, ["a", "b"]]') as List;
  for (final value in values) {
    print('decoded \${Channel.fromJson(value).toJson()}');
  }
}
`,
  );

  const run = await dart(
    workspace.path,
    'dart pub get >/dev/null && dart analyze --no-fatal-warnings lib && dart run main.dart',
  );

  assert.equal(run.exitCode, 0, `${run.stdout}\n${run.stderr}`);
  assert.doesNotMatch(run.stdout, /error -|unreachable_switch_case/);
  assert.deepEqual(
    run.stdout.split('\n').filter((line) => line.startsWith('decoded ')),
    [
      'decoded dev',
      'decoded preview',
      'decoded https://example.com/feed',
      'decoded nightly',
      'decoded 3.5',
      'decoded [a, b]',
    ],
  );
});
