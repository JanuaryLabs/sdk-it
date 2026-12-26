import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { binary, empty, formdata, text, toRequest } from '@sdk-it/runtime';

describe('toRequest', () => {
  test('a path variable is a name of ASCII letters, digits and underscores in braces; other braces stay', () => {
    const names = [
      'petId',
      'owner_2',
      '9',
      '_',
      'absent',
      'pet-id',
      'é',
      'a b',
    ];
    const input = {
      petId: 'a/b',
      owner_2: 0,
      '9': 'nine',
      _: '',
      'pet-id': 'dash',
      é: 'accent',
      'a b': 'space',
    };

    const { url } = toRequest(
      'GET',
      '/{petId}/{owner_2}/{9}/x{_}{absent}/{unknown}y/{{petId}}/{pet-id}/{é}/{a b}/{}',
      empty(input, {
        contentType: 'application/empty',
        inputHeaders: [],
        inputQuery: [],
        inputBody: [],
        inputParams: names,
      }),
      'https://api.test',
    );

    assert.equal(
      decodeURI(url.pathname),
      '/a%2Fb/0/nine/x/y/{petId}/{pet-id}/{é}/{a b}/{}',
    );
  });

  test('a query sends one entry per item of an array, a Date as ISO text, and nothing for a field left out', () => {
    const { url } = toRequest(
      'GET',
      '/pets',
      empty(
        {
          tags: ['a b', 'c'],
          since: new Date('2026-01-02T03:04:05Z'),
          offset: 0,
          sold: false,
          name: '',
          explicit: undefined,
        },
        {
          contentType: 'application/empty',
          inputHeaders: [],
          inputQuery: [
            'tags',
            'since',
            'offset',
            'sold',
            'name',
            'explicit',
            'absent',
          ],
          inputBody: [],
          inputParams: [],
        },
      ),
      'https://api.test',
    );

    assert.deepEqual(Array.from(url.searchParams), [
      ['tags', 'a b'],
      ['tags', 'c'],
      ['since', '2026-01-02T03:04:05.000Z'],
      ['offset', '0'],
      ['sold', 'false'],
      ['name', ''],
    ]);
  });

  test('a header sends an array joined by commas, a Date as ISO text, and nothing for a field left out', () => {
    const { init } = toRequest(
      'GET',
      '/pets',
      empty(
        {
          'X-Tags': ['a', 'b'],
          'X-Since': new Date('2026-01-02T03:04:05Z'),
          'X-Offset': 0,
          'X-Sold': false,
          'X-Name': '',
          'X-Explicit': undefined,
        },
        {
          contentType: 'application/empty',
          inputHeaders: [
            'X-Tags',
            'X-Since',
            'X-Offset',
            'X-Sold',
            'X-Name',
            'X-Explicit',
            'X-Absent',
          ],
          inputQuery: [],
          inputBody: [],
          inputParams: [],
        },
      ),
      'https://api.test',
    );

    assert.deepEqual(Object.fromEntries(init.headers), {
      'x-tags': 'a,b',
      'x-since': '2026-01-02T03:04:05.000Z',
      'x-offset': '0',
      'x-sold': 'false',
      'x-name': '',
    });
  });

  test('a raw body that is an object goes to fetch as it is, whatever its class', () => {
    const bytes = new TextEncoder().encode('bytes');

    const { init } = toRequest(
      'POST',
      '/files',
      binary(
        { $body: bytes },
        {
          contentType: 'application/octet-stream',
          inputHeaders: [],
          inputQuery: [],
          inputBody: ['$body'],
          inputParams: [],
        },
      ),
      'https://api.test',
    );

    assert.equal(init.body, bytes);
  });

  test('a raw body that is a number sends its text, and one left out sends no body', async () => {
    const props = {
      contentType: 'text/plain',
      inputHeaders: [],
      inputQuery: [],
      inputBody: ['$body'],
      inputParams: [],
    };

    const zero = toRequest(
      'POST',
      '/notes',
      text({ $body: 0 }, props),
      'https://api.test',
    );
    const absent = toRequest(
      'POST',
      '/notes',
      text({}, props),
      'https://api.test',
    );

    assert.equal(await new Request(zero.url, zero.init).text(), '0');
    assert.equal(new Request(absent.url, absent.init).body, null);
  });

  test('a form sends a Blob as a file and any other value as its text, one entry per item of an array', async () => {
    const born = new Date('2026-01-02T03:04:05Z');

    const { url, init } = toRequest(
      'POST',
      '/pets',
      formdata(
        {
          photo: new Blob(['bytes']),
          ages: [0, 2],
          nickname: '',
          vaccinated: false,
          note: null,
          born,
        },
        {
          contentType: 'multipart/form-data',
          inputHeaders: [],
          inputQuery: [],
          inputBody: [
            'photo',
            'ages',
            'nickname',
            'vaccinated',
            'note',
            'born',
            'absent',
          ],
          inputParams: [],
        },
      ),
      'https://api.test',
    );

    const form = await new Request(url, init).formData();
    const [photo, ...others] = await Promise.all(
      Array.from(form, async ([name, value]) => [
        name,
        value instanceof Blob ? await value.text() : value,
      ]),
    );
    assert.ok(form.get('photo') instanceof Blob);
    assert.deepEqual(photo, ['photo', 'bytes']);
    assert.deepEqual(others, [
      ['ages', '0'],
      ['ages', '2'],
      ['nickname', ''],
      ['vaccinated', 'false'],
      ['note', 'null'],
      ['born', String(born)],
    ]);
  });
});
