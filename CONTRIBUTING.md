# Contributing to FreshSearch

This project welcomes contributions and suggestions. Most contributions require you to
agree to a Contributor License Agreement (CLA) declaring that you have the right to,
and actually do, grant us the rights to use your contribution. For details, visit
[https://cla.opensource.microsoft.com](https://cla.opensource.microsoft.com).

When you submit a pull request, a CLA bot will automatically determine whether you need
to provide a CLA and decorate the PR appropriately (e.g., status check, comment). Simply
follow the instructions provided by the bot. You will only need to do this once across
all repositories using our CLA.

This project follows the [Microsoft Open Source Code of Conduct](CODE_OF_CONDUCT.md).
For usage questions and ordinary bugs, see [support](SUPPORT.md). Report security
vulnerabilities privately using [SECURITY.md](SECURITY.md), not public issues.

## Development

This repository owns the standalone public benchmark: its CLI, scorer, methodology, approved
public datasets, examples, and offline tests. Scoring changes must be explicit,
versioned, and covered by offline regression tests. Provider-specific payload
normalization belongs in the provider adapters rather than the neutral scorer.
Use readable contract identifiers and preserve distinct compatibility formats.

The full offline suite runs on Node.js 22, 24 and 26, including supported patch
updates. Weather contracts record the runtime and timezone-data identity.
From the repository root:

```bash
npm ci --ignore-scripts
npm test
```

Root installation provides pinned development-only dependencies for
`npm run check:zod`, which rebuilds the shared validation bundle and verifies
the hash-bound legacy migration. After changing validation build inputs, run
`npm run build:zod` and `node tools/dependency-licenses.cjs --write`; see the
[dependency review](docs/DEPENDENCY_LICENSE_REVIEW.md). The standalone
`benchmark/` runner remains dependency-free at runtime.

These tests use synthetic or mocked inputs. Do not make live provider, publisher,
or judge calls without explicit authorization, configured credentials, and
reviewed budgets. Never commit credentials, local judge configuration, restricted
publisher content, or live captures.

Keep changes focused and follow the surrounding style. Add regression tests for
behavior changes and update relevant documentation. Preserve original scoring
semantics, third-party notices, and frozen datasets.

Describe the change, relevant issue, and local checks in your pull request.
Use sanitized reproductions; do not attach keys or restricted evidence.

## Public commit identity privacy

Before creating public commits, configure an explicit public name or GitHub handle
and your GitHub no-reply email from **Settings > Emails**. Both the author and
committer identities must be safe; `--author` alone does not fix a committer.
Do not use a device hostname, an employee email, or an automatically inferred identity.
In GitHub's **Settings > Emails**, enable **Keep my email addresses private** and
**Block command line pushes that expose my email**. For web-created commits and
squash merges, confirm GitHub uses the no-reply address; local hooks cannot guard
a commit GitHub creates in the browser.
Run these commands in the standalone checkout, not the private source mirror:

```bash
git config --local user.name "YOUR-GITHUB-HANDLE"
git config --local user.email "YOUR-GITHUB-NOREPLY-EMAIL"
git config --local user.useConfigOnly true
npm run privacy:check
npm run privacy:install-hooks
```

Replace both placeholders before running the commands. The installer changes only
this repository's local Git configuration and refuses to replace existing hooks.
Hooks block unsafe effective identities before committing, non-no-reply emails in
commit messages and attribution trailers, and unsafe author/committer metadata in
all pushed branches' commits since their fork from `origin/main`, including
already-uploaded PR commits, before pushing. Fetch `origin/main` before pushing.
Do not bypass these hooks.

The private exporter also checks the target's effective author and committer before
copying files. After an export, install the hooks before committing the exported
files. Inspect the final release range with:

```bash
node tools/check-commit-metadata.cjs --range BASE-COMMIT-SHA HEAD-COMMIT-SHA
```

Use full commit IDs. The **Commit metadata privacy** workflow checks introduced
commits on pushes and pull requests, including metadata-only changes. Maintainers
should require its `commit-metadata` check in branch protection. CI runs after
upload and is not a substitute for the local pre-push check.

For non-`main` pushes, CI explicitly fetches `origin/main` and checks every commit
after its common ancestor with the pushed head, including replacement ancestors
after a force-push. It does not need the removed pre-push commit. Missing trusted
base refs or unrelated histories fail closed. Pushes to `main` instead require
the distinct existing event `before` commit: using the newly fetched `main` as
its own base would inspect an empty range. PR checks retain their exact event
base/head range.

These safeguards do not rewrite existing commits or remove previously published
metadata. If unsafe metadata was already uploaded, stop publication and arrange
a separately approved history repair with the repository maintainer.

Keep handwritten changes separate from regenerated artifacts when practical.
The scorer and provider-normalization bundles include logical `Module:`
boundaries for review. Review executable changes, contract tests, build hashes
and third-party notices together; do not infer correctness from generated size.
