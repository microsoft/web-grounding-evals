# Dependency and redistribution review

The committed scorer bundles contain third-party code. Their bundled package
names, versions, and declared licenses are listed in
[`../benchmark/build-manifest.json`](../benchmark/build-manifest.json) and
[`../benchmark/confirmed-clock-build-manifest.json`](../benchmark/confirmed-clock-build-manifest.json).
Both runtime scorers use the shared Zod dependency in
[`../benchmark/zod.cjs`](../benchmark/zod.cjs), whose build identity is recorded in
[`../benchmark/zod-build-manifest.json`](../benchmark/zod-build-manifest.json).
[`dependency-license-inventory.json`](dependency-license-inventory.json) records
the bundle hash and the declared package list with source license blobs. The
check verifies the bundle hash and consistency with the declared list; it does
not independently identify the packages in the bundle.
[`dependency-license-sources.json`](dependency-license-sources.json) retains the
license texts; [`../NOTICE`](../NOTICE) reproduces them. This is an engineering
inventory and attribution review, not legal advice.

`dom-serializer` 2.0.0 declares MIT, but GitHub classifies its upstream license
as `NOASSERTION`. Its full permission text is reproduced in NOTICE.

The MIT project license applies to Microsoft-authored code; it does not relicense
third-party components, datasets, publisher content, or retained evidence.
Publisher content and provider responses used during live evaluation remain
subject to their owners' terms. The runner does not persist live content, but
collection, judging, derived scores and publication still require authorization.

After a bundle or bundled dependency change, update the manifest and license
sources, then run:

```bash
node tools/dependency-licenses.cjs --write
node tools/dependency-licenses.cjs --check
node tools/apply-license-headers.cjs --check
```

New bundled package versions require their actual license texts and upstream blob
hashes in `dependency-license-sources.json`; the generator rejects missing notices.

## Bounded Zod v4 validation

The original scorers embedded Zod 3.25.76, affected by
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
Both runtime scorers now use actual `zod/v4` 4.6.6, not the package's v3
compatibility entry point. The shared entry point preflights structural limits
and requests bounded early abort. A hash-pinned source adaptation in
`tools/bounded-zod.cjs` extends upstream's aborting-issue behavior to continuable
refinements. The bounded path disables object JIT and visits checks, array
elements and object properties sequentially, including asynchronous validation.
Array size checks reject oversized arrays before element validation; malformed
arrays stop at their first failed element. Ordinary schema-method parsing without
the bounded context retains upstream behavior.
Response and runner/launcher JSON reads also apply byte limits before parsing.

The supported `z` export includes the full Zod v4 construction namespace, including
`record` and `tuple`; the prior one-argument `record(valueSchema)` form is retained.
The top-level bounded parse helpers remain separately exported and available on
`z` for compatibility. This does not claim general Zod v3/v4 API equivalence.
Version-1 record schemas explicitly preserve their previous ISO timestamp grammar,
including minute-only times and colonless offsets, without rewriting stored strings.

Build dependencies are development-only, exactly pinned in the root package and
lockfile. Use `npm install --ignore-scripts --omit-lockfile-registry-resolved`
when updating pins so package-feed URLs are not exported. Every locked tarball now
has SHA-512 integrity. The integrity-only refresh verified each exact-version
tarball against its previous locked digest before calculating SHA-512; package
versions and the dependency graph were unchanged. From the repository root:

```powershell
npm ci --ignore-scripts
npm run build:zod
node tools\dependency-licenses.cjs --write
npm run check:zod
npm test
npm --prefix benchmark run smoke:clean
```

`tools/build-zod.cjs` builds the shared dependency reproducibly from
`benchmark/zod-entry.mjs`, checks the actual license text against an exact-version
reviewed notice, preserves the frozen v3 notice verbatim, rejects v3 runtime inputs,
and records the builder, lockfile, compiler, dependency inputs/integrity,
resource-limit helper and output hashes. Normal execution needs only the
checked-in runtime files, not installed packages or build fixtures.

### Frozen legacy migration

The full legacy application sources are unavailable. Do not reconstruct or
regenerate its scoring logic from a different implementation.
`tools/fixtures/legacy-scorer.cjs` preserves the exact pre-migration public
artifact as an inert, hash-pinned build/test input. It deliberately retains the
old embedded dependency for faithful reproduction; it is **not** a supported
runner or an alternative runtime. Its packages, including Zod 3.25.76, remain
in the license inventory and NOTICE alongside the runtime dependency.

`tools/build-legacy-zod-migration.cjs` rejects different input bytes, locates the
embedded dependency through the JavaScript AST, replaces that module with the
shared dependency, and rewrites schema parse calls to the guarded entry points.
Unknown parse receivers fail closed for review; date, JSON and reviewed HTML
parser calls stay unchanged. `benchmark/legacy-zod-migration-manifest.json`
binds the original public artifact, builder, AST transform/parser, guarded-call
count, dependency version/integrity and resulting artifact. `--check` rebuilds
in memory and compares every output byte, rather than trusting edited hashes.
This is a deterministic dependency migration, **not** a full legacy source build.

The confirmed-clock application has a separate source build. Its manifest also
binds the shared dependency and limit helper; its upstream source build must
regenerate application changes. `npm run build:zod` alone does not regenerate
that application bundle. Both scorer runtime identities and execution receipts
bind the added runtime files. Historical captures still require their original
scorer; only synthetic report provenance is refreshed.

Offline regressions reproduce the original validation amplification and compare
the migrated behavior, byte boundaries, stream cancellation, malformed input,
scoring fixtures, retention and exact replay. These checks do not prove live
provider or judge equivalence. Live calls still require explicit authorization.
