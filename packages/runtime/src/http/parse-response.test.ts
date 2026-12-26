import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Ok, chunked, parse } from '@sdk-it/runtime';

test('a response without a body read as a stream gives a stream that ends at once', async () => {
  const response = new Response(null, { status: 200 });

  const result = await parse(
    [{ type: Ok<ReadableStream>, parser: chunked }],
    response,
  );

  assert.deepEqual(await Array.fromAsync(result.data), []);
});
