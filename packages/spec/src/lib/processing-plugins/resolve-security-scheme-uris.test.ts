import { TemporaryFiles } from '@zukhruf/fs';
import { TcpEndpoint } from '@zukhruf/net';
import { HttpServer } from '@zukhruf/net/http';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import type { OpenAPIDocument } from '@sdk-it/core';
import {
  loadSpec,
  normalizeSecurity,
  processDocument,
  resolveSecuritySchemeUris,
} from '@sdk-it/spec';

function specWith(
  requirement: string,
  extras: Partial<OpenAPIDocument> = {},
): OpenAPIDocument {
  return {
    openapi: '3.2.0',
    info: { title: 'External security', version: '1.0.0' },
    paths: {
      '/records': {
        get: {
          operationId: 'getRecords',
          security: [{ [requirement]: [] }],
          responses: { '204': { description: 'OK' } },
        },
      },
    },
    ...extras,
  };
}

test('resolves a same-document security scheme pointer to its registered name', async () => {
  const { spec, diagnostics } = await processDocument({
    spec: specWith('#/components/securitySchemes/bearer', {
      components: {
        securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
      },
    }),
    plugins: [resolveSecuritySchemeUris(), normalizeSecurity()],
  });

  assert.deepStrictEqual(spec.paths['/records']?.get?.security, [
    { bearer: [] },
  ]);
  assert.deepStrictEqual(Object.keys(spec.components.securitySchemes), [
    'bearer',
  ]);
  assert.deepStrictEqual(diagnostics, []);
});

test('resolves a relative security scheme URI against the document $self', async () => {
  await using workspace = await new TemporaryFiles().directory(
    'resolve-scheme-uri-',
  );
  const directory = workspace.path;
  writeFileSync(
    join(directory, 'auth.json'),
    JSON.stringify({
      components: {
        securitySchemes: {
          apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
        },
      },
    }),
  );

  const { spec, diagnostics } = await processDocument({
    spec: specWith('./auth.json#/components/securitySchemes/apiKey', {
      $self: pathToFileURL(join(directory, 'openapi.json')).href,
    }),
    plugins: [resolveSecuritySchemeUris(), normalizeSecurity()],
  });

  assert.deepStrictEqual(spec.components.securitySchemes, {
    apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
  });
  assert.deepStrictEqual(spec.paths['/records']?.get?.security, [
    { apiKey: [] },
  ]);
  assert.deepStrictEqual(diagnostics, []);
});

test('resolves an absolute security scheme URI over http', async () => {
  const requested: (string | undefined)[] = [];
  await using server = await new HttpServer((request, response) => {
    requested.push(request.url);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        components: {
          securitySchemes: { oauth: { type: 'http', scheme: 'bearer' } },
        },
      }),
    );
  }).serve(new TcpEndpoint());
  const { spec, diagnostics } = await processDocument({
    spec: specWith(
      `${server.origin}/schemes.json#/components/securitySchemes/oauth`,
    ),
    plugins: [resolveSecuritySchemeUris(), normalizeSecurity()],
  });

  assert.deepStrictEqual(requested, ['/schemes.json']);
  assert.deepStrictEqual(spec.components.securitySchemes, {
    oauth: { type: 'http', scheme: 'bearer' },
  });
  assert.deepStrictEqual(spec.paths['/records']?.get?.security, [
    { oauth: [] },
  ]);
  assert.deepStrictEqual(diagnostics, []);
});

test('fetches each referenced document once when several schemes share it', async () => {
  let calls = 0;
  await using server = await new HttpServer((_request, response) => {
    calls++;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        components: {
          securitySchemes: {
            reader: { type: 'apiKey', in: 'header', name: 'X-Reader' },
            writer: { type: 'apiKey', in: 'header', name: 'X-Writer' },
          },
        },
      }),
    );
  }).serve(new TcpEndpoint());
  const base = `${server.origin}/schemes.json`;
  const { spec } = await processDocument({
    spec: specWith(`${base}#/components/securitySchemes/reader`, {
      security: [{ [`${base}#/components/securitySchemes/writer`]: [] }],
    }),
    plugins: [resolveSecuritySchemeUris()],
  });

  assert.equal(calls, 1);
  assert.deepStrictEqual(Object.keys(spec.components.securitySchemes).sort(), [
    'reader',
    'writer',
  ]);
});

test('reports the URI that failed and leaves the requirement unresolved', async () => {
  await using workspace = await new TemporaryFiles().directory(
    'resolve-scheme-uri-',
  );
  const directory = workspace.path;
  writeFileSync(join(directory, 'auth.json'), JSON.stringify({}));

  const { spec, diagnostics } = await processDocument({
    spec: specWith('./auth.json#/components/securitySchemes/missing', {
      $self: pathToFileURL(join(directory, 'openapi.json')).href,
    }),
    plugins: [resolveSecuritySchemeUris(), normalizeSecurity()],
  });

  assert.deepStrictEqual(
    diagnostics.map(({ code, plugin }) => ({ code, plugin })),
    [
      {
        code: 'unresolvable-security-scheme-uri',
        plugin: 'resolve-security-scheme-uris',
      },
      {
        code: 'unresolved-security-scheme',
        plugin: 'normalize-security',
      },
    ],
  );
  const [failure] = diagnostics;
  assert.ok(failure);
  assert.match(
    failure.message,
    /\.\/auth\.json#\/components\/securitySchemes\/missing/,
  );
  assert.deepStrictEqual(spec.components.securitySchemes, {});
});

test('a URI whose target has no known scheme type is reported as not a Security Scheme Object', async () => {
  await using workspace = await new TemporaryFiles().directory(
    'resolve-scheme-uri-',
  );
  const directory = workspace.path;
  writeFileSync(
    join(directory, 'auth.json'),
    JSON.stringify({
      components: {
        securitySchemes: { legacy: { type: 'custom', name: 'X-Legacy' } },
      },
    }),
  );

  const { spec, diagnostics } = await processDocument({
    spec: specWith('./auth.json#/components/securitySchemes/legacy', {
      $self: pathToFileURL(join(directory, 'openapi.json')).href,
    }),
    plugins: [resolveSecuritySchemeUris(), normalizeSecurity()],
  });

  assert.deepStrictEqual(
    diagnostics.map(({ code, plugin }) => ({ code, plugin })),
    [
      {
        code: 'unresolvable-security-scheme-uri',
        plugin: 'resolve-security-scheme-uris',
      },
      {
        code: 'unresolved-security-scheme',
        plugin: 'normalize-security',
      },
    ],
  );
  assert.match(JSON.stringify(diagnostics[0]), /not a Security Scheme Object/);
  assert.deepStrictEqual(spec.components.securitySchemes, {});
});

test('treats a bare component-shaped name as a name, never as a document', async () => {
  let calls = 0;
  await using server = await new HttpServer((_request, response) => {
    calls++;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ type: 'http', scheme: 'bearer' }));
  }).serve(new TcpEndpoint());
  const { diagnostics } = await processDocument({
    spec: specWith('auth.json', {
      $self: `${server.origin}/openapi.json`,
    }),
    plugins: [resolveSecuritySchemeUris(), normalizeSecurity()],
  });

  assert.equal(calls, 0);
  assert.deepStrictEqual(
    diagnostics.map(({ code }) => code),
    ['unresolved-security-scheme'],
  );
});

test('loadSpec stamps $self so a relative URI has a base to resolve against', async () => {
  await using workspace = await new TemporaryFiles().directory(
    'resolve-scheme-uri-',
  );
  const directory = workspace.path;
  const location = join(directory, 'openapi.json');
  writeFileSync(location, JSON.stringify(specWith('bearer')));

  const spec: OpenAPIDocument = (await loadSpec(location)).spec;

  assert.equal(spec.$self, pathToFileURL(location).href);
});
