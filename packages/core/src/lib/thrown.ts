import {
  type BinaryExpression,
  type CallExpression,
  type Expression,
  type Identifier,
  type NewExpression,
  type Node,
  NodeFlags,
  type ParameterDeclaration,
  type SuperExpression,
  SyntaxKind,
  type VariableDeclaration,
} from '@typescript/native/ast';
import {
  isBinaryExpression,
  isCallExpression,
  isConditionalExpression,
  isIdentifier,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isShorthandPropertyAssignment,
  isSuperExpression,
  isVariableDeclaration,
  isVariableDeclarationList,
} from '@typescript/native/ast/is';
import {
  type Checker,
  type Symbol as TsSymbol,
  type Type,
} from '@typescript/native/sync';

import { referencedSymbol } from './deriver.ts';
import {
  OuterExpressionKinds,
  skipOuterExpressions,
} from './outer-expressions.ts';
import type { ModuleExportDeclaration } from './response-analyzer.ts';

/**
 * What a member read gives: a type, or a literal value that a library's run
 * time sets and no type spells (evlog's and Hono's default status 500; the
 * TypeScript 7.1 checker has no factory for a number literal type).
 */
export type ThrownValue =
  | { readonly kind: 'type'; readonly type: Type }
  | { readonly kind: 'literal'; readonly value: string | number };

/**
 * What a thrown error carries in one member: the expression its throw site
 * gives the member, read in `scope` (the construction or call it is written
 * in), else its type or literal value.
 */
export type ThrownMember =
  | {
      readonly kind: 'expression';
      readonly expression: Expression;
      readonly scope: Node;
    }
  | ThrownValue;

/** The string or number literal a value is, if it is one. */
export function literalOf(value: ThrownValue): string | number | undefined {
  switch (value.kind) {
    case 'literal':
      return value.value;
    case 'type':
      return value.type.isStringLiteralType() ||
        value.type.isNumberLiteralType()
        ? value.type.value
        : undefined;
  }
}

/** Each member a thrown error carries, by name. */
export type ThrownMembers = ReadonlyMap<string, ThrownMember>;

/** A subclass constructor's `super(...)`, which constructs its base class. */
export type SuperCall = CallExpression & {
  readonly expression: SuperExpression;
};

export function isSuperCall(node: Node): node is SuperCall {
  return isCallExpression(node) && isSuperExpression(node.expression);
}

/** The arguments a class is constructed with: `new X(...)`, or the `super(...)` of a class that extends it. */
export type Construction = NewExpression | SuperCall;

/**
 * Reads the members that an error class which ships only its declaration gets
 * from its construction, such as `new HTTPException(409, { message })`.
 */
export interface ConstructedErrorReader {
  /** The class it reads. The analysis calls it only for that class, matched by the symbol it resolves to, never by name. */
  readonly declaration: ModuleExportDeclaration;
  construct(construction: Construction, checker: Checker): ThrownMembers;
}

/** Reads the members of the error a factory call returns, such as an error catalog entry. */
export interface FactoryErrorReader {
  call(call: CallExpression, checker: Checker): ThrownMembers | undefined;
}

export type ThrownErrorReader = ConstructedErrorReader | FactoryErrorReader;

/** A value a route throws: its construction, its type, its classes and its members. */
export interface ThrowSite {
  readonly thrown: Expression;
  readonly type: Type;
  /** The thrown class and each class it extends, nearest first, by the checker's base types. */
  readonly chain: readonly TsSymbol[];
  readonly members: ThrownMembers;
}

/** A class type and each class it extends, nearest first. */
export function classChain(type: Type, checker: Checker): TsSymbol[] {
  const chain: TsSymbol[] = [];
  let current: Type | undefined = type;
  while (current) {
    const symbol = current.getSymbol();
    if (!symbol || chain.some(({ id }) => id === symbol.id)) {
      break;
    }
    chain.push(symbol);
    const target: Type = current.isTypeReference()
      ? current.getTarget()
      : current;
    current = target.isClassOrInterface()
      ? checker.getBaseTypes(target)[0]
      : undefined;
  }
  return chain;
}

/** Each equality operator, and whether it holds when its operands are equal. */
const equalities = new Map<SyntaxKind, boolean>([
  [SyntaxKind.EqualsEqualsEqualsToken, true],
  [SyntaxKind.EqualsEqualsToken, true],
  [SyntaxKind.ExclamationEqualsEqualsToken, false],
  [SyntaxKind.ExclamationEqualsToken, false],
]);

/** A handler-local `const` a name refers to, with its initializer. */
interface LocalConst {
  readonly declaration: VariableDeclaration;
  readonly initializer: Expression;
}

/**
 * An error handler's error parameter, with what the checker answers about the
 * nodes its bindings read. Every throw site binds the same handler, so each
 * answer is asked once per node and checker, not once per site.
 */
class ErrorParameter {
  readonly #name: Identifier;
  readonly #symbol: TsSymbol;
  readonly #checker: Checker;
  readonly #isError: Answers<Identifier, boolean> = new WeakMap();
  readonly #locals: Answers<Node, LocalConst | undefined> = new WeakMap();
  readonly #types: Answers<Node, Type> = new WeakMap();
  readonly #referenced: Answers<Node, TsSymbol | undefined> = new WeakMap();

  constructor(parameter: ParameterDeclaration, checker: Checker) {
    const symbol = isIdentifier(parameter.name)
      ? checker.getSymbolAtLocation(parameter.name)
      : undefined;
    if (!isIdentifier(parameter.name) || !symbol) {
      throw new Error(
        `The error handler's parameter ${parameter.name.getText()} has no symbol`,
      );
    }
    this.#name = parameter.name;
    this.#symbol = symbol;
    this.#checker = checker;
  }

  /** Whether `node` is an identifier that refers to the parameter. Only one that spells its name can. */
  is(node: Node): boolean {
    return (
      isIdentifier(node) &&
      node.text === this.#name.text &&
      memo(
        this.#isError,
        node,
        () => this.#checker.getSymbolAtLocation(node)?.id === this.#symbol.id,
      )
    );
  }

  /** The `const` that a name (`cause`, or the shorthand `{ cause }`) refers to. */
  localConst(node: Node): LocalConst | undefined {
    return memo(this.#locals, node, () => {
      const symbol = isShorthandPropertyAssignment(node)
        ? this.#checker.getShorthandAssignmentValueSymbol(node)
        : isIdentifier(node)
          ? this.#checker.getSymbolAtLocation(node)
          : undefined;
      const declaration = symbol?.valueDeclaration?.resolve();
      if (
        !declaration ||
        !isVariableDeclaration(declaration) ||
        !declaration.initializer ||
        !isVariableDeclarationList(declaration.parent) ||
        !(declaration.parent.flags & NodeFlags.Const)
      ) {
        return undefined;
      }
      return { declaration, initializer: declaration.initializer };
    });
  }

  typeAt(node: Node): Type {
    return memo(this.#types, node, () => this.#checker.getTypeAtLocation(node));
  }

  referenced(node: Node): TsSymbol | undefined {
    return memo(this.#referenced, node, () =>
      referencedSymbol(node, this.#checker),
    );
  }
}

/** The checker's answer for each node, an `undefined` answer included. */
type Answers<K extends Node, V> = WeakMap<K, { readonly value: V }>;

/** The answer `answers` holds for `node`, computed once. */
function memo<K extends Node, V>(
  answers: Answers<K, V>,
  node: K,
  compute: () => V,
): V {
  let answer = answers.get(node);
  if (!answer) {
    answer = { value: compute() };
    answers.set(node, answer);
  }
  return answer.value;
}

const errorParameters = new WeakMap<
  Checker,
  WeakMap<ParameterDeclaration, ErrorParameter>
>();

/** The one `ErrorParameter` of `parameter` for `checker`, which every binding of its handler shares. */
function errorParameter(
  parameter: ParameterDeclaration,
  checker: Checker,
): ErrorParameter {
  let parameters = errorParameters.get(checker);
  if (!parameters) {
    parameters = new WeakMap();
    errorParameters.set(checker, parameters);
  }
  let shared = parameters.get(parameter);
  if (!shared) {
    shared = new ErrorParameter(parameter, checker);
    parameters.set(parameter, shared);
  }
  return shared;
}

/**
 * Decides a condition on the error parameter for one throw site:
 * `error instanceof X` is true when X is in the site's class chain and false
 * otherwise; an equality is decided by `equal`; `!`, `&&` and `||` combine;
 * anything else is undecided.
 */
class Narrowing {
  readonly #error: ErrorParameter;
  readonly #chain: readonly TsSymbol[];
  readonly #equal: (comparison: BinaryExpression) => boolean | undefined;

  constructor(
    error: ErrorParameter,
    chain: readonly TsSymbol[],
    equal: (comparison: BinaryExpression) => boolean | undefined,
  ) {
    this.#error = error;
    this.#chain = chain;
    this.#equal = equal;
  }

  decide(condition: Expression): boolean | undefined {
    const expression = skipOuterExpressions(
      condition,
      OuterExpressionKinds.Parentheses,
    );
    if (
      isPrefixUnaryExpression(expression) &&
      expression.operator === SyntaxKind.ExclamationToken
    ) {
      const operand = this.decide(expression.operand);
      return operand === undefined ? undefined : !operand;
    }
    if (!isBinaryExpression(expression)) {
      return undefined;
    }
    const operator = expression.operatorToken.kind;
    const equality = equalities.get(operator);
    if (equality !== undefined) {
      const equal = this.#equal(expression);
      return equal === undefined ? undefined : equal === equality;
    }
    if (operator === SyntaxKind.InstanceOfKeyword) {
      return this.#isError(expression.left)
        ? this.#inChain(expression.right)
        : undefined;
    }
    if (
      operator !== SyntaxKind.BarBarToken &&
      operator !== SyntaxKind.AmpersandAmpersandToken
    ) {
      return undefined;
    }
    const left = this.decide(expression.left);
    const right = this.decide(expression.right);
    const absorbing = operator === SyntaxKind.BarBarToken;
    if (left === absorbing || right === absorbing) {
      return absorbing;
    }
    return left === undefined || right === undefined ? undefined : !absorbing;
  }

  #isError(expression: Expression): boolean {
    const operand = skipOuterExpressions(
      expression,
      OuterExpressionKinds.Parentheses,
    );
    return this.#error.is(operand);
  }

  #inChain(name: Expression): boolean | undefined {
    const symbol = this.#error.referenced(name);
    if (!symbol) {
      return undefined;
    }
    return this.#chain.some(({ id }) => id === symbol.id);
  }
}

/**
 * The error an error handler reads, bound to one throw site: a read of a
 * member off the handler's error parameter (`error.status`) stands for what
 * the site gives that member, and a condition on the parameter is decided by
 * the site's classes, or, for `error.code === 'x'`, by the one literal the
 * member holds.
 */
export class ThrownBinding {
  readonly site: ThrowSite;
  readonly #parameter: ParameterDeclaration;
  readonly #error: ErrorParameter;
  readonly #members: ThrownMembers;
  readonly #narrowing: Narrowing;
  readonly #checker: Checker;
  /** The handler-local consts whose initializer this binding is reading, so a const met again inside its own initializer is read by its type. */
  #expanding: ReadonlySet<VariableDeclaration> = new Set();

  constructor(
    error: ParameterDeclaration,
    site: ThrowSite,
    checker: Checker,
    members: ThrownMembers = site.members,
  ) {
    this.site = site;
    this.#parameter = error;
    this.#error = errorParameter(error, checker);
    this.#members = members;
    this.#checker = checker;
    this.#narrowing = new Narrowing(this.#error, site.chain, (comparison) =>
      this.#equal(comparison),
    );
  }

  decide(condition: Expression): boolean | undefined {
    return this.#narrowing.decide(condition);
  }

  /** The member `node` reads off the error parameter, as `status` for `error.status`. */
  memberRead(node: Node): string | undefined {
    if (!isPropertyAccessExpression(node)) {
      return undefined;
    }
    const receiver = skipOuterExpressions(
      node.expression,
      OuterExpressionKinds.Parentheses,
    );
    return this.#error.is(receiver) ? node.name.text : undefined;
  }

  /** Whether `node` is the error parameter itself, which stands for the value the site throws. */
  isError(node: Node): boolean {
    return this.#error.is(node);
  }

  member(name: string): ThrownMember | undefined {
    return this.#members.get(name);
  }

  /** Whether `node` reads the error parameter anywhere in it, also through a handler-local const it names. */
  readsError(node: Node): boolean {
    return this.#readsError(node, this.#expanding);
  }

  #readsError(
    node: Node,
    expanding: ReadonlySet<VariableDeclaration>,
  ): boolean {
    if (this.#error.is(node)) {
      return true;
    }
    const local = this.#error.localConst(node);
    if (local) {
      return (
        !expanding.has(local.declaration) &&
        this.#readsError(
          local.initializer,
          new Set(expanding).add(local.declaration),
        )
      );
    }
    let found = false;
    node.forEachChild((child) => {
      found ||= this.#readsError(child, expanding);
    });
    return found;
  }

  /**
   * What a name sends when it (`cause`, or the shorthand `{ cause }`) is a
   * `const` that the handler declares from the error, as
   * `const cause = { code: error.code }`: its initializer, read with this
   * binding. Only code inside the handler can name its error parameter, so a
   * const whose initializer reads it is the handler's own. A `let` or `var`
   * can be reassigned before it is sent, and a destructured name is no
   * initializer of its own, so those read by their type, as does a const met
   * again inside its own initializer.
   */
  localConst(
    node: Node,
  ): { initializer: Expression; binding: ThrownBinding } | undefined {
    const local = this.#error.localConst(node);
    if (
      !local ||
      this.#expanding.has(local.declaration) ||
      !this.readsError(local.initializer)
    ) {
      return undefined;
    }
    return {
      initializer: local.initializer,
      binding: this.#with(
        this.#members,
        new Set(this.#expanding).add(local.declaration),
      ),
    };
  }

  /** What a member read gives: its bound expression's type, its bound type or literal, else its own type at the read. */
  valueOfRead(read: Expression): ThrownValue {
    const name = this.memberRead(read);
    const member = name === undefined ? undefined : this.member(name);
    if (!member) {
      return { kind: 'type', type: this.#error.typeAt(read) };
    }
    switch (member.kind) {
      case 'expression':
        return {
          kind: 'type',
          type: this.#error.typeAt(member.expression),
        };
      case 'type':
      case 'literal':
        return member;
    }
  }

  /**
   * One binding for each combination of literals that the member reads in
   * the response's `body` and `status` may hold: a member whose type is a
   * union of literals is bound to each literal in turn, so a status
   * `table[error.code]` or `error.code === 'x' ? 404 : 400` reads one key per
   * binding, and members bound to one expression take its literals together.
   * Reads in a branch the site does not take are left out. A member
   * that the status sends as its value (`error.status`) never distributes: a
   * status is one literal the site gives, not each value its type allows.
   */
  distribute(
    body: Expression | undefined,
    status: Expression | undefined,
  ): ThrownBinding[] {
    const reads = new Map<string, Expression>();
    if (body) {
      this.#collectReads(body, reads);
    }
    if (status) {
      this.#collectReads(status, reads);
      for (const sent of this.#sentMembers(status)) {
        reads.delete(sent);
      }
    }
    // Members bound to one expression, as `super(code)` binds message and
    // code, are one value at run time, so they take each literal together.
    const together = new Map<
      Node | string,
      { names: string[]; read: Expression }
    >();
    for (const [name, read] of reads) {
      const member = this.member(name);
      const key = member?.kind === 'expression' ? member.expression : name;
      const group = together.get(key);
      if (group) {
        group.names.push(name);
      } else {
        together.set(key, { names: [name], read });
      }
    }
    let bindings: ThrownBinding[] = [this];
    for (const { names, read } of together.values()) {
      const value = this.valueOfRead(read);
      const literals =
        value.kind === 'type' && value.type.isUnionType()
          ? value.type.getTypes()
          : [];
      if (
        literals.length === 0 ||
        !literals.every((literal) => literal.isLiteralType())
      ) {
        continue;
      }
      bindings = bindings.flatMap((binding) =>
        literals.map((literal) =>
          binding.#bind(names, { kind: 'type', type: literal }),
        ),
      );
    }
    return bindings;
  }

  #bind(names: readonly string[], member: ThrownMember): ThrownBinding {
    const members = new Map(this.#members);
    for (const name of names) {
      members.set(name, member);
    }
    return this.#with(members, this.#expanding);
  }

  #with(
    members: ThrownMembers,
    expanding: ReadonlySet<VariableDeclaration>,
  ): ThrownBinding {
    const binding = new ThrownBinding(
      this.#parameter,
      this.site,
      this.#checker,
      members,
    );
    binding.#expanding = expanding;
    return binding;
  }

  /** The members `expression` may be, through parentheses and each branch of a conditional the site takes. */
  #sentMembers(expression: Expression): string[] {
    const value = skipOuterExpressions(
      expression,
      OuterExpressionKinds.Parentheses,
    );
    if (isConditionalExpression(value)) {
      const taken = this.decide(value.condition);
      if (taken === undefined) {
        return [
          ...this.#sentMembers(value.whenTrue),
          ...this.#sentMembers(value.whenFalse),
        ];
      }
      return this.#sentMembers(taken ? value.whenTrue : value.whenFalse);
    }
    const name = this.memberRead(value);
    return name === undefined ? [] : [name];
  }

  /** Whether a comparison of a member read with a value holds, when both are one literal. */
  #equal(comparison: BinaryExpression): boolean | undefined {
    const { left, right } = comparison;
    if (
      this.memberRead(
        skipOuterExpressions(left, OuterExpressionKinds.Parentheses),
      ) === undefined &&
      this.memberRead(
        skipOuterExpressions(right, OuterExpressionKinds.Parentheses),
      ) === undefined
    ) {
      return undefined;
    }
    const [a, b] = [left, right].map((side) =>
      literalOf(
        this.valueOfRead(
          skipOuterExpressions(side, OuterExpressionKinds.Parentheses),
        ),
      ),
    );
    return a === undefined || b === undefined ? undefined : a === b;
  }

  #collectReads(node: Node, reads: Map<string, Expression>): void {
    if (isConditionalExpression(node)) {
      const taken = this.decide(node.condition);
      if (taken !== undefined) {
        this.#collectReads(taken ? node.whenTrue : node.whenFalse, reads);
        return;
      }
    }
    const local = this.localConst(node);
    if (local) {
      local.binding.#collectReads(local.initializer, reads);
      return;
    }
    const name = this.memberRead(node);
    if (name !== undefined && isPropertyAccessExpression(node)) {
      if (!reads.has(name)) {
        reads.set(name, node);
      }
      return;
    }
    node.forEachChild((child) => this.#collectReads(child, reads));
  }
}
