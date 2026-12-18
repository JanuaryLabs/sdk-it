import type { Checker } from '@typescript/native/sync';

/**
 * The checker methods an analysis asks again and again about one node, symbol,
 * type or name (`resolveName('Error')` 448 times on a 48-route
 * backend). The TypeScript 7.1 client keeps no answer, so each repeat is a
 * round trip to the compiler process.
 */
const repeatedQuestions = [
  'getSymbolAtLocation',
  'getTypeAtLocation',
  'getTypeOfSymbol',
  'resolveName',
  'getRootSymbols',
  'getAliasedSymbol',
  'getDocumentationCommentOfSymbol',
  'getJsDocTagsOfSymbol',
  'isArrayLikeType',
  'getResolvedSignature',
  'getShorthandAssignmentValueSymbol',
  'getTypeArguments',
] as const satisfies readonly (keyof Checker)[];

type Method = ((...args: never[]) => unknown) & { readonly gen: unknown };

/** The answers to one method's questions, one level per argument. */
class Answers {
  readonly #next = new Map<unknown, Answers>();
  #answer: { readonly value: unknown } | undefined;

  of(args: readonly unknown[], ask: () => unknown): unknown {
    let answers = this.#at(args.length);
    for (const arg of args) {
      answers = answers.#at(arg);
    }
    if (answers.#answer === undefined) {
      answers.#answer = { value: ask() };
    }
    return answers.#answer.value;
  }

  #at(key: unknown): Answers {
    let answers = this.#next.get(key);
    if (answers === undefined) {
      answers = new Answers();
      this.#next.set(key, answers);
    }
    return answers;
  }
}

function memoize(method: Method): Method {
  const answers = new Answers();
  return Object.assign(
    (...args: unknown[]): unknown =>
      answers.of(args, (): unknown => Reflect.apply(method, undefined, args)),
    { gen: method.gen },
  );
}

/**
 * The checker of one program, answering each repeated question once. Within a
 * program the answers never change, and TypeScript hands out one object per
 * node, symbol and type, so a question is keyed by its arguments' identity. A
 * newer program (a snapshot that read the disk again) needs a new memo: an
 * unchanged file keeps its node objects across snapshots, but not its answers.
 * The `gen` form of a method asks the process every time.
 */
export function memoizedChecker(checker: Checker): Checker {
  const methods = new Map<PropertyKey, Method>(
    repeatedQuestions.map((name) => [name, memoize(checker[name])]),
  );
  return new Proxy(checker, {
    get: (target, key): unknown =>
      methods.has(key) ? methods.get(key) : Reflect.get(target, key),
  });
}
