export type SSEListener = (eventType: string) => AsyncIterable<string>;

export function sse(response: Response): SSEListener {
  // Every iterator of an event type reads one queue. Each waiting next() keeps
  // its own wake-up in `waiters`, and a push or the end of the stream wakes all
  // of them: a woken next() that finds the queue empty waits again. One shared
  // wake-up slot would let a second iterator overwrite the first one's, which
  // then never wakes.
  const subscribers = new Map<
    string,
    { queue: string[]; waiters: Set<() => void> }
  >();
  let started = false;
  let streamDone = false;
  let streamFailure: { error: unknown } | null = null;

  function wake(waiters: Set<() => void>) {
    for (const resolve of waiters) resolve();
    waiters.clear();
  }

  function dispatch(eventType: string, data: string) {
    const sub = subscribers.get(eventType);
    if (sub) {
      sub.queue.push(data);
      wake(sub.waiters);
    }
  }

  function endAll() {
    streamDone = true;
    for (const sub of subscribers.values()) {
      wake(sub.waiters);
    }
  }

  function startReading() {
    if (started) return;
    started = true;
    const decoder = new TextDecoder();
    let buffer = '';

    // The pump never rejects: the catch below hands a stream failure to the
    // listeners, so nothing awaits it. `void` states that, and keeps generated
    // output clean under @typescript-eslint/no-floating-promises.
    void (async () => {
      try {
        if (response.body === null) {
          throw new TypeError('The response has no body to read events from');
        }
        for await (const value of response.body) {
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop() ?? '';

          for (const part of parts) {
            if (!part.trim()) continue;
            let eventType = 'message';
            let data = '';
            for (const line of part.split('\n')) {
              if (line.startsWith('event:')) {
                eventType = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                data += (data ? '\n' : '') + line.slice(5).trim();
              }
            }
            if (data) dispatch(eventType, data);
          }
        }
      } catch (error) {
        streamFailure = { error };
      }
      endAll();
    })();
  }

  return function listen(eventType: string): AsyncIterable<string> {
    const sub = subscribers.get(eventType) ?? {
      queue: [],
      waiters: new Set(),
    };
    subscribers.set(eventType, sub);
    startReading();

    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<string>> {
            let data = sub.queue.shift();
            while (data === undefined) {
              if (streamFailure) throw streamFailure.error;
              if (streamDone) return { value: undefined, done: true };
              const { promise, resolve }: PromiseWithResolvers<void> =
                Promise.withResolvers();
              sub.waiters.add(resolve);
              await promise;
              data = sub.queue.shift();
            }
            return { value: data, done: false };
          },
          async return(): Promise<IteratorResult<string>> {
            return { value: undefined, done: true };
          },
        };
      },
    };
  };
}
