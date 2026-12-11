// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as zod from 'zod/v4';
import { assertValidationInput } from './input-limits.cjs';

export {
  ZodError, ZodIssueCode, array, boolean, discriminatedUnion, enum, literal,
  never, number, object, string, union,
} from 'zod/v4';

export function safeParse(schema, value) {
  assertValidationInput(value);
  return zod.safeParse(schema, value, { abortEarly: true, jitless: true });
}

export function parse(schema, value) {
  const result = safeParse(schema, value);
  if (!result.success) throw result.error;
  return result.data;
}

export async function safeParseAsync(schema, value) {
  assertValidationInput(value);
  return zod.safeParseAsync(schema, value, { abortEarly: true, jitless: true });
}

export async function parseAsync(schema, value) {
  const result = await safeParseAsync(schema, value);
  if (!result.success) throw result.error;
  return result.data;
}

// Record v1 used Zod 3's ISO grammar, not Zod 4's narrower RFC 3339 grammar.
export function v1Timestamp({ offset = false } = {}) {
  const date = zod.regexes.date.source.slice(1, -1);
  const time = String.raw`(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?`;
  const zone = offset ? String.raw`(?:Z|[+-]\d{2}:?\d{2})` : 'Z';
  return zod.string().regex(new RegExp(`^${date}T${time}${zone}$`));
}

// Public constructors are not the bounded internal parsing facade.
export const z = { ...zod, parse, safeParse, parseAsync, safeParseAsync, record: (key, value, parameters) =>
  value?._zod ? zod.record(key, value, parameters) : zod.record(zod.string(), key, value) };
