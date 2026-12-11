// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parse } = require('acorn');
const { guardSchemaCalls } = require('./validation-transform.cjs');
const { createScorerIdentity } = require('../benchmark/scorer-identity.cjs');
const root = path.resolve(__dirname, '..');
const digest = value => createHash('sha256').update(value).digest('hex');
const read = file => fs.readFileSync(path.join(root, file));
const readJson = file => JSON.parse(read(file));
const json = value => JSON.stringify(value, null, 2) + '\n';
const input = 'tools/fixtures/legacy-scorer.cjs';
const inputSha256 = 'fba6fbc18c13e32e63245f07b958943e2e463ee37c5ecdcc19b7e7f0a810c570';
const inputBundledPackages = [
  { name: 'dom-serializer', version: '2.0.0', license: 'MIT' },
  { name: 'domelementtype', version: '2.3.0', license: 'BSD-2-Clause' },
  { name: 'domhandler', version: '5.0.3', license: 'BSD-2-Clause' },
  { name: 'domutils', version: '3.2.2', license: 'BSD-2-Clause' },
  { name: 'entities', version: '4.5.0', license: 'BSD-2-Clause' },
  { name: 'htmlparser2', version: '10.1.0', license: 'MIT' },
  { name: 'entities', version: '7.0.1', license: 'BSD-2-Clause' },
  { name: 'parse5', version: '7.3.0', license: 'MIT' },
  { name: 'entities', version: '6.0.1', license: 'BSD-2-Clause' },
  { name: 'robots-parser', version: '3.0.1', license: 'MIT' },
  { name: 'zod', version: '3.25.76', license: 'MIT' },
];

function migrate(bytes) {
  if (digest(bytes) !== inputSha256) throw new Error('Legacy migration input differs from its pinned public artifact');
  const source = bytes.toString('utf8');
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  const declaration = name => tree.body.find(node => node.type === 'VariableDeclaration' &&
    node.declarations.some(item => item.id.type === 'Identifier' && item.id.name === name));
  const start = declaration('external_exports');
  const next = declaration('import_node_crypto');
  const beginning = source.lastIndexOf('// node_modules/zod/v3/external.js', start?.start);
  if (!start || !next || beginning < 0 || next.start <= start.end) {
    throw new Error('Legacy validation module boundary changed');
  }
  const migrated = source.slice(0, beginning) +
    '// Module: shared validation\nvar external_exports = require("./zod.cjs");\n\n' + source.slice(next.start);
  const result = guardSchemaCalls(migrated, 'external_exports', { nonSchemaReceivers: ['this', 'Parser2'] });
  if (result.count === 0 || /node_modules\/zod\/v3\//u.test(result.source)) {
    throw new Error('Legacy migration did not replace its validation entry points');
  }
  return result;
}

function outputs() {
  const result = migrate(read(input));
  const dependency = readJson('benchmark/zod-build-manifest.json');
  const zod = readJson('package-lock.json').packages['node_modules/zod'];
  const pins = readJson('package.json').devDependencies;
  for (const name of ['acorn', 'acorn-walk']) {
    if (readJson(`node_modules/${name}/package.json`).version !== pins[name]) {
      throw new Error('AST tools differ from pinned versions; run npm ci');
    }
  }
  const artifact = {
    schemaVersion: 1,
    builder: 'tools/build-legacy-zod-migration.cjs',
    builderSha256: digest(read('tools/build-legacy-zod-migration.cjs')),
    transformSha256: digest(read('tools/validation-transform.cjs')),
    parser: `acorn-${readJson('node_modules/acorn/package.json').version}`,
    input,
    inputSha256,
    inputBundledPackages,
    outputSha256: digest(result.source),
    guardedCalls: result.count,
    timestampSchemaCalls: result.timestampCount,
    validationDependency: { version: zod.version, integrity: zod.integrity,
      outputSha256: dependency.outputSha256 },
  };
  const manifest = {
    outputSha256: artifact.outputSha256,
    bundledPackages: inputBundledPackages.map(item =>
      item.name === 'zod' ? { ...item, version: zod.version } : item),
    inputLimitsSha256: dependency.inputLimitsSha256,
    zodOutputSha256: dependency.outputSha256,
    dependencyBuild: 'zod-build-manifest.json',
    applicationMigration: 'legacy-zod-migration-manifest.json',
  };
  const output = new Map([
    ['benchmark/freshsearch.cjs', result.source],
    ['benchmark/legacy-zod-migration-manifest.json', json(artifact)],
    ['benchmark/build-manifest.json', json(manifest)],
  ]);
  for (const panel of ['ef', 'fcd']) {
    const file = `benchmark/examples/${panel}-results.json`;
    const report = readJson(file);
    report.source = createScorerIdentity(artifact.outputSha256, dependency.outputSha256,
      dependency.inputLimitsSha256);
    output.set(file, json(report));
  }
  return output;
}

if (require.main === module) {
  const [mode, ...rest] = process.argv.slice(2);
  if (rest.length || !['--capture', '--write', '--check'].includes(mode)) {
    throw new Error('Usage: node tools/build-legacy-zod-migration.cjs --capture|--write|--check');
  }
  if (mode === '--capture') {
    const bytes = read('benchmark/freshsearch.cjs');
    migrate(bytes);
    fs.mkdirSync(path.dirname(path.join(root, input)), { recursive: true });
    if (fs.existsSync(path.join(root, input))) throw new Error('Legacy input already exists');
    fs.writeFileSync(path.join(root, input), bytes);
  } else {
    for (const [file, content] of outputs()) {
      const bytes = Buffer.from(content);
      if (mode === '--write') fs.writeFileSync(path.join(root, file), bytes);
      else if (!read(file).equals(bytes)) throw new Error(`Stale legacy migration artifact: ${file}`);
    }
    console.log('PASS: hash-bound legacy validation migration is reproducible.');
  }
}

module.exports = { migrate, outputs, input };
