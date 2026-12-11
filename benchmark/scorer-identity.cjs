// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const { createHash } = require('node:crypto');
const version = 'freshsearch-scorer-identity-v1';
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const BENCHMARK_SOURCE_FILES = Object.freeze([
  'run.mjs', 'trace.mjs', 'retention.mjs', 'runtime.mjs', 'input-limits.cjs', 'zod.cjs',
  'scorer-identity.cjs', 'ef.mjs', 'ef-clock.mjs', 'providers/normalization.cjs',
  'evaluate.mjs', 'evaluation-report.mjs', 'report.mjs', 'freshsearch.cjs',
  'freshsearch-confirmed-clock.cjs',
]);

function createScorerIdentity(outputSha256, zodOutputSha256, inputLimitsSha256) {
  if (![outputSha256, zodOutputSha256, inputLimitsSha256].every(validHash)) {
    throw new Error('Scorer identity requires application, validator and input-limit SHA-256 hashes');
  }
  const identitySha256 = createHash('sha256')
    .update(JSON.stringify([version, outputSha256, zodOutputSha256, inputLimitsSha256])).digest('hex');
  return { version, outputSha256, zodOutputSha256, inputLimitsSha256, identitySha256 };
}

function parseScorerIdentity(source) {
  if (!source || !validHash(source.outputSha256)) throw new Error('Invalid scorer identity');
  if (['version', 'identitySha256', 'zodOutputSha256', 'inputLimitsSha256'].every(key => !(key in source))) {
    return { outputSha256: source.outputSha256 };
  }
  const expected = createScorerIdentity(source.outputSha256, source.zodOutputSha256, source.inputLimitsSha256);
  if (source.version !== version || source.identitySha256 !== expected.identitySha256) {
    throw new Error('Scorer identity fingerprint mismatch');
  }
  return expected;
}

module.exports = { createScorerIdentity, parseScorerIdentity, BENCHMARK_SOURCE_FILES };
