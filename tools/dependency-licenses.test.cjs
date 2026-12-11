// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { generate } = require('./dependency-licenses.cjs');
const { validateNotices } = require('./build-zod.cjs');

test('Zod requires exact-version notices and never rewrites the frozen v3 attribution', () => {
  const notices = [
    { name: 'zod', version: '3.25.76', text: 'Frozen license' },
    { name: 'zod', version: '4.6.6', text: 'Current license' },
  ];
  const original = structuredClone(notices);
  validateNotices(notices, '4.6.6', 'Current license');
  assert.deepEqual(notices, original);
  assert.throws(() => validateNotices(notices, '4.6.7', 'Current license'), /Exact-version/);
  assert.throws(() => validateNotices(notices, '4.6.6', 'Changed license'), /Exact-version/);
  assert.throws(() => validateNotices(notices.slice(0, 1), '4.6.6', 'Frozen license'), /Exact-version/);
  notices.push({ name: 'zod', version: '4.6.7', text: 'Changed license' });
  validateNotices(notices, '4.6.7', 'Changed license');
  assert.deepEqual(notices[0], original[0]);
});

test('generated NOTICE includes every versioned license without trailing whitespace', () => {
  const root = path.resolve(__dirname, '..');
  const { notice } = generate(root);
  const sources = JSON.parse(fs.readFileSync(path.join(root, 'docs/dependency-license-sources.json'), 'utf8'));
  for (const source of sources) {
    assert.ok(notice.includes(`${source.name}@${source.version}`));
    assert.ok(notice.includes(source.text.replace(/[ \t]+$/gm, '').trimEnd()));
  }
  assert.doesNotMatch(notice, /[ \t]+$/m);
  assert.ok(notice.endsWith('\n') && !notice.endsWith('\n\n'));
});

test('rejects bundle drift and missing or mismatched package notices', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freshsearch-licenses-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const directory of ['benchmark', 'benchmark/providers', 'docs', 'tools', 'tools/fixtures'])
    fs.mkdirSync(path.join(root, directory));
  const repo = path.resolve(__dirname, '..');
  for (const file of ['benchmark/build-manifest.json', 'benchmark/freshsearch.cjs',
    'benchmark/confirmed-clock-build-manifest.json', 'benchmark/freshsearch-confirmed-clock.cjs',
    'benchmark/providers/normalization.cjs', 'benchmark/zod.cjs', 'benchmark/zod-build-manifest.json',
    'benchmark/legacy-zod-migration-manifest.json', 'tools/fixtures/legacy-scorer.cjs',
    'docs/dependency-license-sources.json'])
    fs.copyFileSync(path.join(repo, file), path.join(root, file));
  const manifestPath = path.join(root, 'benchmark/build-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath));
  const legacyOnlyPackage = manifest.bundledPackages.find(item => item.name === 'parse5');
  legacyOnlyPackage.license = 'incorrect';
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => generate(root), /Conflicting bundled license|Missing or mismatched bundled notice/);
  manifest.bundledPackages = manifest.bundledPackages.filter(item => item.name !== 'parse5');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const migrationPath = path.join(root, 'benchmark/legacy-zod-migration-manifest.json');
  const migration = JSON.parse(fs.readFileSync(migrationPath));
  migration.inputBundledPackages = migration.inputBundledPackages.filter(item => item.name !== 'parse5');
  fs.writeFileSync(migrationPath, JSON.stringify(migration));
  assert.throws(() => generate(root), /exactly the bundled package versions/);
  fs.appendFileSync(path.join(root, 'benchmark/freshsearch.cjs'), 'changed');
  assert.throws(() => generate(root), /bundle hash mismatch/);
});

test('rejects drift in confirmed-clock scorer and provider-normalization bundles', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freshsearch-clock-licenses-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const directory of ['benchmark', 'benchmark/providers', 'docs', 'tools', 'tools/fixtures'])
    fs.mkdirSync(path.join(root, directory));
  const repo = path.resolve(__dirname, '..');
  for (const file of ['benchmark/build-manifest.json', 'benchmark/freshsearch.cjs',
    'benchmark/confirmed-clock-build-manifest.json', 'benchmark/freshsearch-confirmed-clock.cjs',
    'benchmark/providers/normalization.cjs', 'benchmark/zod.cjs', 'benchmark/zod-build-manifest.json',
    'benchmark/legacy-zod-migration-manifest.json', 'tools/fixtures/legacy-scorer.cjs',
    'docs/dependency-license-sources.json'])
    fs.copyFileSync(path.join(repo, file), path.join(root, file));
  for (const file of ['benchmark/freshsearch-confirmed-clock.cjs', 'benchmark/providers/normalization.cjs',
    'benchmark/zod.cjs']) {
    const original = fs.readFileSync(path.join(root, file));
    fs.appendFileSync(path.join(root, file), 'changed');
    assert.throws(() => generate(root), /bundle hash mismatch/);
    fs.writeFileSync(path.join(root, file), original);
  }
});
