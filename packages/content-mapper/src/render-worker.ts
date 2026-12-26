import { MessagePort, workerData } from 'node:worker_threads';

import { isRecord } from './is-record.ts';
import { renderImport } from './render-document.ts';

function isChannel(
  value: unknown,
): value is { signal: Int32Array; port: MessagePort } {
  return (
    isRecord(value) &&
    value['signal'] instanceof Int32Array &&
    value['port'] instanceof MessagePort
  );
}

function isRequest(
  value: unknown,
): value is { fileName: string; content: string } {
  return (
    isRecord(value) &&
    typeof value['fileName'] === 'string' &&
    typeof value['content'] === 'string'
  );
}

const channel: unknown = workerData;
if (!isChannel(channel)) {
  throw new TypeError('The render worker needs a signal and a port');
}
const { signal, port } = channel;

async function answer(request: unknown) {
  try {
    if (!isRequest(request)) {
      throw new TypeError('A render request needs a fileName and a content');
    }
    port.postMessage({
      rendered: await renderImport(request.fileName, request.content),
    });
  } catch (error) {
    port.postMessage({
      error: Error.isError(error) ? error.message : String(error),
    });
  }
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
}

port.on('message', (request: unknown) => {
  void answer(request);
});
