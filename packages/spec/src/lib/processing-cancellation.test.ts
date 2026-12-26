import { untilAborted } from '@zukhruf/async';
import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import type { ReferenceObject, ResponseObject } from 'openapi3-ts/oas31';

import { resolveRef } from '@sdk-it/core/ref.js';
import {
  type ProcessingDiagnostic,
  type ProcessingDocument,
  enrichExamples,
  processDocument,
} from '@sdk-it/spec';

void test.each(
  [new Error('cancel processing'), 'cancel processing'],
  (reason) =>
    test(`processing aborts a pending plugin with ${typeof reason} reason`, async (t) => {
      const controller = new AbortController();
      const pending = Promise.withResolvers<undefined>();
      let nextPluginRan = false;
      const processing = processDocument({
        spec: {
          openapi: '3.1.0',
          info: { title: 'Cancellation', version: '1' },
          paths: {},
        },
        signal: controller.signal,
        plugins: [
          { name: 'pending', process: () => pending.promise },
          {
            name: 'next',
            process: () => {
              nextPluginRan = true;
            },
          },
        ],
      });
      const rejected = assert.rejects(processing, (error) => error === reason);

      try {
        controller.abort(reason);
        await untilAborted(rejected, t.signal);
        assert.equal(nextPluginRan, false);
      } finally {
        pending.resolve(undefined);
        await rejected;
      }
    }),
);

void test.each(['generate', 'validate'] as const, (phase) =>
  test.each(['valid', 'invalid', 'rejected'] as const, (result) =>
    test(`aborting example ${phase} ignores a late ${result} result`, async (t) => {
      const controller = new AbortController();
      const reason = new Error('stop examples');
      const entered = Promise.withResolvers<undefined>();
      const pending = Promise.withResolvers<unknown>();
      const finished = Promise.withResolvers<undefined>();
      const diagnostics: ProcessingDiagnostic[] = [];
      const observed: ProcessingDocument[] = [];
      let validations = 0;
      let nextPluginRan = false;
      const enrichment = enrichExamples({
        generate({ spec, signal }) {
          assert.equal(signal, controller.signal);
          observed.push(spec);
          if (phase === 'generate') {
            entered.resolve(undefined);
            return pending.promise;
          }
          return 'generated';
        },
        async validate({ signal }) {
          assert.equal(signal, controller.signal);
          validations++;
          entered.resolve(undefined);
          return Boolean(await pending.promise);
        },
      });
      const processing = processDocument({
        spec: {
          openapi: '3.1.0',
          info: { title: 'Examples', version: '1' },
          paths: {
            '/example': {
              get: {
                responses: {
                  '200': {
                    description: 'Example',
                    content: {
                      'application/json': { schema: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        },
        signal: controller.signal,
        onDiagnostic(diagnostic) {
          diagnostics.push(diagnostic);
        },
        plugins: [
          {
            ...enrichment,
            async process(context) {
              try {
                await enrichment.process(context);
              } finally {
                finished.resolve(undefined);
              }
            },
          },
          {
            name: 'next',
            process: () => {
              nextPluginRan = true;
            },
          },
        ],
      });
      const rejected = assert.rejects(processing, (error) => error === reason);

      try {
        await untilAborted(entered.promise, t.signal);
        controller.abort(reason);
        await untilAborted(rejected, t.signal);
        await untilAborted(finished.promise, t.signal);
      } finally {
        controller.abort(reason);
        if (result === 'rejected') pending.reject(new Error('late failure'));
        else
          pending.resolve(
            phase === 'generate'
              ? result === 'valid'
                ? 'generated'
                : 42
              : result === 'valid',
          );
        await finished.promise;
        await rejected;
      }
      await setImmediate();
      const [document] = observed;
      assert.ok(document);
      const operation = document.paths['/example']?.get;
      assert.ok(operation?.responses);
      const responses: Record<string, ResponseObject | ReferenceObject> =
        operation.responses;
      assert.ok(responses['200']);
      const response = resolveRef<ResponseObject>(document, responses['200']);
      const media = response.content?.['application/json'];
      assert.ok(media);
      assert.equal(media.example, undefined);
      assert.deepEqual(diagnostics, []);
      assert.equal(validations, phase === 'validate' ? 1 : 0);
      assert.equal(nextPluginRan, false);
    }),
  ),
);
