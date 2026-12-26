import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { type RequestConfig, createSecurityInterceptor } from '@sdk-it/runtime';

function requestConfig(): RequestConfig {
  return {
    url: new URL('https://api.test/pets'),
    init: { method: 'GET', headers: new Headers() },
  };
}

describe('createSecurityInterceptor', () => {
  test('applies the credential the way the scheme passed in describes it', async () => {
    const { before } = createSecurityInterceptor(
      [{ apiKey: [] }],
      { apiKey: 'secret' },
      { apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' } },
    );
    assert.ok(before);

    const config = await before(requestConfig());

    assert.equal(config.init.headers.get('X-API-Key'), 'secret');
  });

  test('joins a cookie credential to the Cookie header the request already has', async () => {
    const { before } = createSecurityInterceptor(
      [{ session: [] }],
      { session: 'value' },
      { session: { type: 'apiKey', in: 'cookie', name: 'key' } },
    );
    assert.ok(before);
    const request = requestConfig();
    request.init.headers.set('Cookie', 'a=1');

    const config = await before(request);

    assert.equal(config.init.headers.get('Cookie'), 'a=1; key=value');
  });

  test('sends a cookie credential alone when the Cookie header is empty', async () => {
    const { before } = createSecurityInterceptor(
      [{ session: [] }],
      { session: 'value' },
      { session: { type: 'apiKey', in: 'cookie', name: 'key' } },
    );
    assert.ok(before);
    const request = requestConfig();
    request.init.headers.set('Cookie', '');

    const config = await before(request);

    assert.equal(config.init.headers.get('Cookie'), 'key=value');
  });

  test('puts each credential of a requirement only where its scheme says', async () => {
    const { before } = createSecurityInterceptor(
      [{ inHeader: [], inQuery: [] }],
      { inHeader: 'header secret', inQuery: 'query secret' },
      {
        inHeader: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
        inQuery: { type: 'apiKey', in: 'query', name: 'api_key' },
      },
    );
    assert.ok(before);

    const config = await before(requestConfig());

    assert.deepEqual(Object.fromEntries(config.init.headers), {
      'x-api-key': 'header secret',
    });
    assert.deepEqual(Object.fromEntries(config.url.searchParams), {
      api_key: 'query secret',
    });
  });

  test('refuses a requirement that names a scheme the schemes passed in lack', async () => {
    const { before } = createSecurityInterceptor(
      [{ partnerAuth: [] }],
      { partnerAuth: 'token' },
      {},
    );
    assert.ok(before);

    await assert.rejects(async () => before(requestConfig()), {
      message: 'Unsupported external security scheme: partnerAuth',
    });
  });
});
