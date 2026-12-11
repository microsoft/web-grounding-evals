// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { migrate, input } = require('./build-legacy-zod-migration.cjs');
const { guardSchemaCalls } = require('./validation-transform.cjs');

test('pinned original reproduces array traversal and issue amplification; AST migration fixes both', () => {
  const root = path.resolve(__dirname, '..');
  const before = fs.readFileSync(path.join(root, input));
  const after = migrate(before).source;
  const observations = [before.toString('utf8'), after].map(source => {
    const filename = path.join(root, 'benchmark/freshsearch.cjs');
    const bundled = new Module(filename);
    bundled.filename = filename;
    bundled.require = Module.createRequire(filename);
    bundled._compile(source + '\nmodule.exports = external_exports;', filename);
    const z = bundled.exports;
    let walked = 0;
    const schema = z.array(z.string().superRefine(() => walked++)).max(2);
    const run = (schema, value) => z.safeParse ? z.safeParse(schema, value) : schema.safeParse(value);
    run(schema, ['a', 'b', 'c']);
    const issues = run(z.array(z.string()), Array(10000).fill(0)).error.issues.length;
    return { walked, issues };
  });
  assert.deepEqual(observations, [{ walked: 3, issues: 10000 }, { walked: 0, issues: 1 }]);
  assert.equal(after, migrate(before).source);
  assert.throws(() => migrate(Buffer.concat([before, Buffer.from('\n')])), /pinned public artifact/u);
});

test('schema-call transform preserves non-schema parsing and fails closed on unknown receivers', () => {
  const source = 'const item = z.string(); const schema = z.array(item); schema.safeParse(value); JSON.parse(text); Date.parse(time);';
  const result = guardSchemaCalls(source, 'z');
  assert.equal(result.count, 1);
  assert.match(result.source, /z.safeParse\(schema, value\)/u);
  assert.match(result.source, /JSON.parse\(text\); Date.parse\(time\)/u);
  assert.throws(() => guardSchemaCalls('unknown.parse(value)', 'z'), /Unreviewed parse receivers/u);
});
