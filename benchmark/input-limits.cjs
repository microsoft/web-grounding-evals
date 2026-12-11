// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const { createReadStream } = require('node:fs');

const INPUT_LIMITS = Object.freeze({
  responseBytes: 1048576,
  fileBytes: 16 * 1048576,
  collectionEntries: 10000,
  values: 100000,
  depth: 64,
});

class InputLimitError extends Error {
  constructor(message) {
    super(`Input limit exceeded: ${message}`);
    this.name = 'InputLimitError';
  }
}

function assertValidationInput(input) {
  let values = 0;
  let stringBytes = 0;
  const ancestors = new Set();
  function visit(value, depth) {
    if (++values > INPUT_LIMITS.values) throw new InputLimitError('too many values');
    if (depth > INPUT_LIMITS.depth) throw new InputLimitError('nesting is too deep');
    if (typeof value === 'string') {
      stringBytes += Buffer.byteLength(value, 'utf8');
      if (stringBytes > INPUT_LIMITS.fileBytes) throw new InputLimitError('text is too large');
    }
    if (!value || typeof value !== 'object') return;
    if (ancestors.has(value)) throw new InputLimitError('cyclic input');
    ancestors.add(value);
    if (Array.isArray(value) || value instanceof Map || value instanceof Set) {
      const size = Array.isArray(value) ? value.length : value.size;
      if (size > INPUT_LIMITS.collectionEntries) throw new InputLimitError('collection has too many entries');
      for (const item of value) visit(item, depth + 1);
    } else {
      let entries = 0;
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        if (++entries > INPUT_LIMITS.collectionEntries) throw new InputLimitError('object has too many entries');
        visit(key, depth + 1);
        visit(value[key], depth + 1);
      }
    }
    ancestors.delete(value);
  }
  visit(input, 0);
}

function parseJson(chunks) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  const value = JSON.parse(text);
  assertValidationInput(value);
  return value;
}

async function readJsonResponse(response) {
  if (Number(response.headers.get('content-length')) > INPUT_LIMITS.responseBytes) {
    await response.body?.cancel();
    throw new InputLimitError('declared response body exceeds 1048576 bytes');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Response body is unavailable');
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > INPUT_LIMITS.responseBytes) {
        await reader.cancel();
        throw new InputLimitError('received response body exceeds 1048576 bytes');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return parseJson(chunks);
}

async function readJsonFile(filename) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of createReadStream(filename, { highWaterMark: 65536 })) {
    bytes += chunk.byteLength;
    if (bytes > INPUT_LIMITS.fileBytes) throw new InputLimitError('JSON file exceeds 16777216 bytes');
    chunks.push(chunk);
  }
  return parseJson(chunks);
}

module.exports = { INPUT_LIMITS, InputLimitError, assertValidationInput, readJsonResponse, readJsonFile };
