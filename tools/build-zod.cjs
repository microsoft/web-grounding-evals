// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const esbuild = require('esbuild');
const { boundedValidationSource } = require('./bounded-zod.cjs');
const root = path.resolve(__dirname, '..');
const digest = value => createHash('sha256').update(value).digest('hex');
const read = file => fs.readFileSync(path.join(root, file));
const readJson = file => JSON.parse(read(file));
const json = value => JSON.stringify(value, null, 2) + '\n';

function validateNotices(notices, version, license) {
  const frozen = notices.filter(item => item.name === 'zod' && item.version === '3.25.76');
  const runtime = notices.filter(item => item.name === 'zod' && item.version === version);
  if (frozen.length !== 1 || runtime.length !== 1 || runtime[0].text !== license) {
    throw new Error('Exact-version Zod notices are required; review the runtime license before regenerating');
  }
}

async function outputs() {
  const dependencies = readJson('package.json').devDependencies;
  const lock = readJson('package-lock.json');
  for (const dependency of Object.values(lock.packages)) {
    if (dependency.resolved && new URL(dependency.resolved).hostname !== 'registry.npmjs.org') {
      throw new Error('Build lockfile must not disclose package-feed URLs; use --omit-lockfile-registry-resolved');
    }
  }
  const zod = readJson('node_modules/zod/package.json');
  if (zod.version !== dependencies.zod || esbuild.version !== dependencies.esbuild ||
    lock.packages['node_modules/zod'].version !== zod.version) {
    throw new Error('Build dependencies differ from pinned versions; run npm ci');
  }
  const result = await esbuild.build({
    absWorkingDir: root,
    entryPoints: ['benchmark/zod-entry.mjs'],
    outfile: 'benchmark/zod.cjs',
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['./input-limits.cjs'],
    write: false,
    metafile: true,
    legalComments: 'inline',
    plugins: [{
      name: 'bounded-validation',
      setup(build) {
        build.onLoad({ filter: /[/\\]zod[/\\]v4[/\\]core[/\\]schemas\.js$/ }, args => ({
          contents: boundedValidationSource(fs.readFileSync(args.path, 'utf8')),
          loader: 'js',
        }));
      },
    }],
    banner: { js: '// Copyright (c) Microsoft Corporation.\n' +
      '// Microsoft-authored portions are licensed under the MIT license.\n' +
      '// Third-party components retain their licenses; see ../NOTICE.\n' },
  });
  const inputs = Object.keys(result.metafile.inputs).sort().map(file => ({
    file, sha256: digest(read(file)),
  }));
  if (inputs.some(({ file }) => /(?:^|\/)zod\/v3\//u.test(file))) {
    throw new Error('The validation dependency must not include zod/v3');
  }
  const bundled = result.outputFiles[0].contents;
  const manifest = {
    schemaVersion: 1,
    builder: 'tools/build-zod.cjs',
    builderSha256: digest(read('tools/build-zod.cjs')),
    boundedValidationSha256: digest(read('tools/bounded-zod.cjs')),
    compiler: `esbuild-${esbuild.version}`,
    lockfileSha256: digest(read('package-lock.json')),
    entryPoint: 'benchmark/zod-entry.mjs',
    inputSha256: digest(json(inputs)),
    outputSha256: digest(bundled),
    inputLimitsSha256: digest(read('benchmark/input-limits.cjs')),
    dependencyIntegrity: lock.packages['node_modules/zod'].integrity,
    bundledPackages: [{ name: 'zod', version: zod.version, license: zod.license }],
  };
  const notices = readJson('docs/dependency-license-sources.json');
  validateNotices(notices, zod.version, read('node_modules/zod/LICENSE').toString('utf8'));
  return new Map([
    ['benchmark/zod.cjs', bundled],
    ['benchmark/zod-build-manifest.json', json(manifest)],
  ]);
}

if (require.main === module) {
  const [mode, ...rest] = process.argv.slice(2);
  if (rest.length || !['--write', '--check'].includes(mode)) {
    throw new Error('Usage: node tools/build-zod.cjs --write|--check');
  }
  outputs().then(result => {
    for (const [file, content] of result) {
      const bytes = Buffer.from(content);
      if (mode === '--write') fs.writeFileSync(path.join(root, file), bytes);
      else if (!read(file).equals(bytes)) throw new Error(`Stale validation artifact: ${file}; run npm run build:zod`);
    }
    console.log('PASS: shared Zod v4 bundle is reproducible.');
  }).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { outputs, validateNotices };
