// Kept apart from deriver.ts so reading derived types never loads the TypeScript compiler.
export const deriveSymbol: unique symbol = Symbol.for('serialize');
export const $types: unique symbol = Symbol.for('types');
