import { untilAborted } from '@zukhruf/async';
import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { OpenAPIObject } from 'openapi3-ts/oas31';
import { type Plugin, build } from 'vite';

import { writeFiles } from '@sdk-it/core/file-system.js';
import sdkIt from '@sdk-it/vite';

function spec(operationId: string): OpenAPIObject {
  return {
    openapi: '3.1.0',
    info: { title: operationId, version: '1.0.0' },
    paths: {
      [`/${operationId}`]: {
        get: {
          operationId,
          tags: ['example'],
          responses: {
            '200': {
              description: 'Value',
              content: { 'application/json': { schema: { type: 'string' } } },
            },
          },
        },
      },
    },
  };
}

// Rolldown (Vite 8) awaits buildStart hooks one by one, so another plugin's
// hook cannot see that a queued sdkIt build has started; the wrapper can.
function entering(plugin: Plugin, entered: () => void): Plugin {
  const hook = plugin.buildStart;
  if (typeof hook !== 'function') {
    throw new Error(`${plugin.name} has no buildStart function`);
  }
  return {
    ...plugin,
    buildStart(options) {
      const pending = hook.call(this, options);
      entered();
      return pending;
    },
  };
}

function buildWith(plugin: Plugin, root: string) {
  return build({
    configFile: false,
    root,
    logLevel: 'silent',
    build: { rolldownOptions: { input: join(root, 'main.js') }, write: false },
    plugins: [plugin],
  });
}

void test.each(['object', 'file', 'function'] as const, (source) =>
  test(`${source} builds restore generated SDK content after A to B to A`, async () => {
    await using workspace = await new TemporaryFiles().directory(
      'sdk-it-vite-cache-',
    );
    await writeFile(join(workspace.path, 'main.js'), '');
    const output = join(workspace.path, 'sdk');
    const formatted: string[] = [];
    const snapshots: string[] = [];

    for (const operation of ['getAlpha', 'getBeta', 'getAlpha', 'getAlpha']) {
      const document = spec(operation);
      await writeFile(
        join(workspace.path, 'openapi.json'),
        JSON.stringify(document),
      );
      const settings = {
        name: 'Example',
        packageName: '@acme/example-client',
        output,
        readme: false,
        formatCode: () => {
          formatted.push(operation);
        },
      };
      await buildWith(
        source === 'object'
          ? sdkIt.document(document, settings)
          : source === 'file'
            ? sdkIt.file('openapi.json', settings)
            : sdkIt.lazy(async () => 'openapi.json', settings),
        workspace.path,
      );
      snapshots.push(await readFile(join(output, 'api', 'example.ts'), 'utf8'));
    }

    assert.notEqual(
      snapshots[0],
      snapshots[1],
      'A and B must generate different clients',
    );
    assert.equal(
      snapshots[2],
      snapshots[0],
      'returning to A must restore its client',
    );
    assert.equal(snapshots[3], snapshots[0]);
    assert.deepEqual(
      formatted,
      ['getAlpha', 'getBeta', 'getAlpha'],
      'only the latest completed generation can be reused',
    );
  }),
);

test('concurrent different specs serialize writes and formatting for one output', async () => {
  await using workspace = await new TemporaryFiles().directory(
    'sdk-it-vite-concurrent-',
  );
  await writeFile(join(workspace.path, 'main.js'), '');
  const output = join(workspace.path, 'sdk');
  const active = new Set<string>();
  const completed: string[] = [];
  let overlapping = false;

  const results = await Promise.allSettled(
    ['getAlpha', 'getBeta', 'getGamma'].map((operation) =>
      buildWith(
        sdkIt.document(spec(operation), {
          name: 'Example',
          packageName: '@acme/example-client',
          output: operation === 'getBeta' ? `${output}/.` : output,
          readme: false,
          async writer(directory, contents) {
            active.add(operation);
            overlapping ||= active.size > 1;
            await setImmediate();
            await writeFiles(directory, contents);
          },
          async formatCode({ output }) {
            await setImmediate();
            await writeFile(join(output, 'formatted.txt'), operation);
            active.delete(operation);
            completed.push(operation);
          },
        }),
        workspace.path,
      ),
    ),
  );

  assert.equal(
    overlapping,
    false,
    'different generations must never write the same output concurrently',
  );
  assert.deepEqual(
    results.map((result) => result.status),
    ['fulfilled', 'fulfilled', 'fulfilled'],
  );
  assert.equal(completed.length, 3);
  assert.equal(active.size, 0);
  assert.equal(
    await readFile(join(output, 'formatted.txt'), 'utf8'),
    completed.at(-1),
  );
  const client = await readFile(join(output, 'api', 'example.ts'), 'utf8');
  const last = completed[2];
  if (last === undefined) throw new Error('fewer than three generations ran');
  assert.ok(
    client.includes(last),
    'final client must match the last complete generation',
  );
});

void test.each([false, true], (failFirst) =>
  test(`queued A to B to A restores A after the first generation ${failFirst ? 'fails' : 'succeeds'}`, async (t) => {
    await using workspace = await new TemporaryFiles().directory(
      'sdk-it-vite-queue-',
    );
    await writeFile(join(workspace.path, 'main.js'), '');
    const output = join(workspace.path, 'sdk');
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const formatted: string[] = [];
    const firstFailure = new Error('first formatter failed');
    const alpha = sdkIt.document(spec('getAlpha'), {
      name: 'Example',
      packageName: '@acme/example-client',
      output,
      readme: false,
      async formatCode() {
        formatted.push('A');
        if (formatted.length === 1) {
          entered.resolve(undefined);
          await release.promise;
          if (failFirst) throw firstFailure;
        }
      },
    });
    const beta = sdkIt.document(spec('getBeta'), {
      name: 'Example',
      packageName: '@acme/example-client',
      output,
      readme: false,
      formatCode() {
        formatted.push('B');
      },
    });
    const first = buildWith(alpha, workspace.path);
    // Attach rejection handling before releasing a failing formatter.
    const builds = [first];
    let settled = Promise.allSettled(builds);
    try {
      await untilAborted(entered.promise, t.signal);
      for (const plugin of [beta, beta, alpha]) {
        const queued = Promise.withResolvers<undefined>();
        builds.push(
          buildWith(
            entering(plugin, () => queued.resolve(undefined)),
            workspace.path,
          ),
        );
        settled = Promise.allSettled(builds);
        await untilAborted(queued.promise, t.signal);
      }
    } finally {
      release.resolve(undefined);
      await settled;
    }
    const results = await settled;
    assert.deepEqual(
      results.map((result) => result.status),
      [
        failFirst ? 'rejected' : 'fulfilled',
        'fulfilled',
        'fulfilled',
        'fulfilled',
      ],
    );
    if (failFirst) {
      await assert.rejects(first, /first formatter failed/);
    }
    await buildWith(alpha, workspace.path);
    assert.deepEqual(
      formatted,
      ['A', 'B', 'A'],
      'queued duplicate B shares work and completed A stays cached',
    );
    const client = await readFile(join(output, 'api', 'example.ts'), 'utf8');
    assert.match(client, /getAlpha/);
    assert.doesNotMatch(client, /getBeta/);
  }),
);
