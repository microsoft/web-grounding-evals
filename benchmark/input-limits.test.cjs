// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { INPUT_LIMITS, InputLimitError, assertValidationInput, readJsonResponse, readJsonFile } =
  require('./input-limits.cjs');

test('JSON response byte limit accepts the boundary and cancels declared or streamed overflow', async () => {
  const atLimit = Buffer.from(`"${'x'.repeat(INPUT_LIMITS.responseBytes - 2)}"`);
  assert.equal((await readJsonResponse(new Response(atLimit))).length, atLimit.length - 2);
  for (const declared of [undefined, '1', String(INPUT_LIMITS.responseBytes + 1)]) {
    let cancelled = false;
    let pulls = 0;
    const body = new ReadableStream({
      pull(controller) {
        pulls++;
        if (pulls === 1) controller.enqueue(atLimit);
        else controller.enqueue(new Uint8Array([32]));
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const headers = declared === undefined ? {} : { 'content-length': declared };
    await assert.rejects(readJsonResponse(new Response(body, { headers })), InputLimitError);
    assert.equal(cancelled, true);
    assert.equal(pulls, declared === String(INPUT_LIMITS.responseBytes + 1) ? 0 : 2);
  }
});

test('JSON readers reject malformed JSON and UTF-8 rather than returning a fallback', async () => {
  await assert.rejects(readJsonResponse(new Response('{bad')), SyntaxError);
  await assert.rejects(readJsonResponse(new Response(new Uint8Array([34, 255, 34]))), TypeError);
});

test('JSON file limit applies before parsing and counts bytes, not characters', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'freshsearch-input-limits-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'capture.json');
  await fs.writeFile(filename, `"${' '.repeat(INPUT_LIMITS.fileBytes - 2)}"`);
  assert.equal((await readJsonFile(filename)).length, INPUT_LIMITS.fileBytes - 2);
  await fs.appendFile(filename, ' ');
  await assert.rejects(readJsonFile(filename), /JSON file exceeds/u);
  await fs.writeFile(filename, `"${'\u00e9'.repeat(INPUT_LIMITS.fileBytes / 2)}"`);
  await assert.rejects(readJsonFile(filename), /JSON file exceeds/u);
});

test('validation preflight bounds nested, broad, cyclic and oversized collection inputs', () => {
  assert.doesNotThrow(() => assertValidationInput(Array(INPUT_LIMITS.collectionEntries).fill(null)));
  assert.throws(() => assertValidationInput(Array(INPUT_LIMITS.collectionEntries + 1).fill(null)),
    /collection has too many entries/u);
  const nested = Array.from({ length: INPUT_LIMITS.depth + 1 }).reduce(value => [value], null);
  assert.throws(() => assertValidationInput(nested), /nesting is too deep/u);
  const shared = Array(1000).fill(null);
  assert.throws(() => assertValidationInput(Array(101).fill(shared)), /too many values/u);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => assertValidationInput(cyclic), /cyclic input/u);
});

for (const filename of ['freshsearch.cjs', 'freshsearch-confirmed-clock.cjs']) {
  test(`${filename}: shared v4 rejects oversized arrays before validating elements`, async () => {
    const file = path.join(__dirname, filename);
    const bundled = new Module(file);
    bundled.filename = file;
    bundled.require = Module.createRequire(file);
    bundled._compile(`${await fs.readFile(file, 'utf8')}\nmodule.exports = ${
      filename === 'freshsearch.cjs' ? 'external_exports' : 'module.exports.z'};`, file);
    const z = bundled.exports;
    let walked = 0;
    const element = z.string().superRefine(() => { walked++; });
    for (const schema of [z.array(element).max(2), z.array(element).length(2)]) {
      for (const result of [z.safeParse(schema, ['a', 'b', 'c']),
        await z.safeParseAsync(schema, ['a', 'b', 'c'])]) {
        assert.equal(result.success, false);
        assert.equal(result.error.issues.length, 1);
        assert.equal(result.error.issues[0].code, 'too_big');
      }
      assert.equal(walked, 0);
    }
    assert.deepEqual(z.parse(z.array(z.string()).max(2), ['a', 'b']), ['a', 'b']);
    assert.throws(() => z.parse(z.array(z.string()), Array(INPUT_LIMITS.collectionEntries + 1).fill(0)),
      /collection has too many entries/u);
    const invalid = Array(INPUT_LIMITS.collectionEntries).fill(0);
    for (const result of [
      z.safeParse(z.array(z.string()), invalid),
      await z.safeParseAsync(z.array(z.string()), invalid),
      z.safeParse(z.array(z.union([z.string(), z.boolean()])), invalid),
    ]) {
      assert.equal(result.success, false);
      assert.equal(result.error.issues.length, 1);
    }
  });
}

test('bounded validation stops on refinements, including async checks and nested properties', async () => {
  const { z, safeParse, safeParseAsync } = require('./zod.cjs');
  for (const parse of [safeParse, safeParseAsync]) {
    let walked = 0;
    const element = z.string().superRefine((_value, context) => {
      walked++;
      context.addIssue({ code: 'custom', message: 'Too short' });
    });
    const result = await parse(z.array(element), ['a', 'b', 'c']);
    assert.equal(result.success, false);
    assert.equal(result.error.issues.length, 1);
    assert.equal(walked, 1);
    for (const schema of [
      z.array(z.string().min(2)),
      z.array(z.object({ first: z.string().min(2), second: z.string().min(2) })),
      z.object({}).catchall(z.string().min(2)),
    ]) {
      const input = schema.type === 'object' ? { first: 'a', second: 'b' } :
        schema.element.type === 'object' ? [{ first: 'a', second: 'b' }] : ['a', 'b', 'c'];
      const invalid = await parse(schema, input);
      assert.equal(invalid.success, false);
      assert.equal(invalid.error.issues.length, 1);
    }
  }
  let walked = 0;
  const asynchronous = z.string().refine(async () => { walked++; return false; });
  const invalid = await safeParseAsync(z.array(asynchronous), ['a', 'b', 'c']);
  assert.equal(invalid.error.issues.length, 1);
  assert.equal(walked, 1);
  assert.deepEqual(safeParse(z.union([z.number(), z.string()]), 'valid').data, 'valid');
});

test('public z retains record and tuple constructors and ordinary schema parsing', () => {
  const { z } = require('./freshsearch-confirmed-clock.cjs');
  assert.deepEqual(z.record(z.string()).parse({ key: 'value' }), { key: 'value' });
  assert.deepEqual(z.record(z.string(), z.number()).parse({ count: 2 }), { count: 2 });
  assert.deepEqual(z.tuple([z.string(), z.number()]).parse(['value', 2]), ['value', 2]);
  assert.equal(z.array(z.string().min(2)).safeParse(['a', 'b', 'c']).error.issues.length, 3);
});

test('v1 run-record timestamps preserve minute precision and colonless offsets verbatim', async () => {
  const base = JSON.parse(await fs.readFile(path.join(__dirname, 'examples/ef.json'), 'utf8')).records[0];
  for (const file of ['./freshsearch.cjs', './freshsearch-confirmed-clock.cjs']) {
    const portable = require(file);
    for (const requestTime of ['2026-11-05T18:00Z', '2026-11-05T18:00:00+0000',
      '2026-11-05T18:00:00.123456+05:30']) {
      const record = portable.parseFreshSearchRunRecord({ ...base, requestTime });
      assert.equal(record.requestTime, requestTime);
    }
    for (const requestTime of ['2026-02-30T18:00Z', '2026-11-05T25:00Z',
      '2026-11-05T18:00', '2026-11-05T18:00Z\njunk']) {
      assert.throws(() => portable.parseFreshSearchRunRecord({ ...base, requestTime }));
    }
  }
});

test('confirmed-clock reading and response entry points enforce structural limits', async () => {
  const file = path.join(__dirname, 'freshsearch-confirmed-clock.cjs');
  const bundled = new Module(file);
  bundled.filename = file;
  bundled.require = Module.createRequire(file);
  bundled._compile(`${await fs.readFile(file, 'utf8')}
module.exports = { validateFreshSearchClockReading, validateFreshSearchClockResponse };`, file);
  const content = JSON.stringify({ reading: Array(INPUT_LIMITS.collectionEntries + 1).fill(null) });
  const input = { contract: { category: 'weather' } };
  for (const validate of Object.values(bundled.exports)) {
    assert.throws(() => validate(content, input), InputLimitError);
  }
});
