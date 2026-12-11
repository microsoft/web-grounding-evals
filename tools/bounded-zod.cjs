// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const { createHash } = require('node:crypto');

// Upstream abortEarly stops only on non-continuable issues. Keep ordinary public
// parsing unchanged; serialize the bounded path and stop on every failed check.
function boundedValidationSource(source) {
  const digest = createHash('sha256').update(source).digest('hex');
  if (digest !== '0ee56e8afbae28eeb1060a162ad7e56f0675ee6fb83f0ae56bea2e088f6cdbc0') {
    throw new Error('Zod bounded-validation source changed; review the adaptation');
  }
  const insert = (anchor, addition) => {
    if (source.split(anchor).length !== 2) throw new Error('Zod bounded-validation boundary changed');
    source = source.replace(anchor, anchor + addition);
  };
  insert('const runChecks = (payload, checks, ctx) => {', `
            if (ctx?.abortEarly) {
                if (payload.memo) return payload;
                return firstIssue(checks, ch => {
                    if (ch._zod.def.when && !ch._zod.def.when(payload)) return;
                    const start = payload.issues.length;
                    return afterCheck(ch._zod.check(payload), () =>
                        util.attachSchema(payload.issues, start, inst));
                }, payload);
            }
`);
  const arrayLoop = 'const abortEarly = ctx?.abortEarly;\n        for (let i = 0; i < input.length; i++) {';
  if (source.split(arrayLoop).length !== 2) throw new Error('Zod bounded array boundary changed');
  source = source.replace(arrayLoop, `const abortEarly = ctx?.abortEarly;
        if (abortEarly) {
            return firstIssue(Array.from(input.keys()), index =>
                afterCheck(def.element._zod.run({ value: input[index], issues: [] }, ctx),
                    result => handleArrayResult(result, payload, index)), payload);
        }
        for (let i = 0; i < input.length; i++) {`);
  insert('const shape = value.shape;', `
        if (ctx?.abortEarly) {
            const parsed = firstIssue(value.allKeys, key => {
                if (key === "__proto__") return;
                const element = shape[key]._zod;
                return afterCheck(element.run({ value: input[key], issues: [] }, ctx),
                    result => handlePropertyResult(result, payload, key, input, element.optin, element.optout));
            }, payload);
            return afterCheck(parsed, () => catchall
                ? handleCatchall(proms, input, payload, ctx, _normalized.value, inst, true)
                : payload);
        }
`);
  insert('const optout = _catchall.optout;', `
    if (abortEarly) {
        return firstIssue(Object.keys(input), key => {
            if (keySet.has(key)) return;
            if (t === "never") {
                payload.issues.push({ code: "unrecognized_keys", keys: [key], input, inst, continue: true });
                return;
            }
            if (key === "__proto__") return;
            return afterCheck(_catchall.run({ value: input[key], issues: [] }, ctx),
                result => handlePropertyResult(result, payload, key, input, optin, optout));
        }, payload);
    }
`);
  return source + `
function afterCheck(result, receive) {
    return result instanceof Promise ? result.then(receive) : receive(result);
}
function firstIssue(items, visit, payload, index = 0) {
    while (index < items.length && payload.issues.length === 0) {
        const result = visit(items[index++]);
        if (result instanceof Promise)
            return result.then(() => firstIssue(items, visit, payload, index));
    }
    return payload;
}
`;
}

module.exports = { boundedValidationSource };
