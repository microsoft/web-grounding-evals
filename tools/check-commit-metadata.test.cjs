// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve, join } = require('node:path');
const { test } = require('node:test');
const {
  assertSafeIdentity,
  assertCurrentIdentity,
  assertMessage,
  assertCommitRange,
  assertOutgoing,
  installHooks,
} = require('./check-commit-metadata.cjs');

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'benchmark-metadata-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && name !== 'EMAIL'),
    ),
    GIT_CONFIG_GLOBAL: join(cwd, 'absent-global-config'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const options = { cwd, env };
  const git = (args) =>
    execFileSync('git', args, {
      ...options,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'Release Maintainer']);
  git(['config', 'user.email', '12345+release-maintainer@users.noreply.github.com']);
  git(['commit', '-q', '--allow-empty', '-m', 'Initial fixture']);
  const base = git(['rev-parse', 'HEAD']);
  git(['update-ref', 'refs/remotes/origin/main', base]);
  return { ...options, git, base };
}

function runCi(repo, name, event) {
  const eventPath = join(repo.cwd, 'event.json');
  writeFileSync(eventPath, JSON.stringify(event));
  return spawnSync(process.execPath, [join(__dirname, 'check-commit-metadata.cjs'), '--ci'], {
    cwd: repo.cwd,
    encoding: 'utf8',
    env: { ...repo.env, GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: eventPath },
  });
}

function rewrittenRelease(t, unsafeField) {
  const repo = fixture(t);
  const remote = join(repo.cwd, 'remote.git');
  const checkout = join(repo.cwd, 'fresh-checkout');
  repo.git(['init', '-q', '--bare', remote]);
  repo.git(['remote', 'add', 'origin', remote]);
  repo.git(['push', '-q', 'origin', 'main']);
  repo.git(['switch', '-q', '-c', 'old-release']);
  repo.git(['commit', '-q', '--allow-empty', '-m', 'Removed release commit']);
  const before = repo.git(['rev-parse', 'HEAD']);
  repo.git(['push', '-q', 'origin', 'HEAD:refs/heads/release']);
  repo.git(['switch', '-q', '-c', 'replacement', repo.base]);
  if (unsafeField && unsafeField !== 'message')
    repo.git(['config', unsafeField, 'contributor@example.invalid']);
  repo.git([
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    unsafeField === 'message'
      ? 'Replacement\n\nCo-authored-by: Contributor <contributor@example.invalid>'
      : 'Replacement ancestor',
  ]);
  if (unsafeField && unsafeField !== 'message') repo.git(['config', '--unset', unsafeField]);
  repo.git(['commit', '-q', '--allow-empty', '-m', 'Safe replacement tip']);
  const after = repo.git(['rev-parse', 'HEAD']);
  repo.git(['push', '-q', '--force', 'origin', 'HEAD:refs/heads/release']);
  repo.git(['clone', '-q', '--no-local', '--branch', 'release', remote, checkout]);
  const options = { cwd: checkout, env: repo.env };
  const git = (args) =>
    execFileSync('git', args, {
      ...options,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  assert.throws(() => git(['cat-file', '-e', `${before}^{commit}`]));
  assert.equal(git(['rev-parse', 'HEAD']), after);
  return {
    ...options,
    git,
    base: repo.base,
    event: { ref: 'refs/heads/release', before, after, forced: true },
  };
}

test('CI validates a rewritten release in a fresh clone without the removed before commit', (t) => {
  const repo = rewrittenRelease(t);
  const result = runCi(repo, 'push', repo.event);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PASS: commit metadata privacy check/);
});

test('rewritten release validation rejects unsafe ancestors even with a safe tip', (t) => {
  for (const field of ['author.email', 'committer.email', 'message']) {
    const repo = rewrittenRelease(t, field);
    for (const event of [
      repo.event,
      { ...repo.event, before: repo.git(['rev-parse', 'HEAD^']), forced: false },
    ]) {
      const result = runCi(repo, 'push', event);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /no-reply email/);
      assert.doesNotMatch(result.stderr, /contributor@example\.invalid/);
    }
  }
});

test('release validation fails closed for a missing or unrelated trusted fetched main base', (t) => {
  const repo = rewrittenRelease(t);
  repo.git(['update-ref', '-d', 'refs/remotes/origin/main']);
  const missing = runCi(repo, 'push', repo.event);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Git privacy inspection failed/);
  const unrelated = repo.git([
    '-c',
    'user.name=Release Maintainer',
    '-c',
    'user.email=12345+release-maintainer@users.noreply.github.com',
    'commit-tree',
    `${repo.base}^{tree}`,
    '-m',
    'Unrelated base',
  ]);
  repo.git(['update-ref', 'refs/remotes/origin/main', unrelated]);
  const disconnected = runCi(repo, 'push', repo.event);
  assert.notEqual(disconnected.status, 0);
  assert.match(disconnected.stderr, /Git privacy inspection failed/);
});

test('ordinary pushes and PR validation keep their exact history boundaries', (t) => {
  const repo = fixture(t);
  repo.git(['commit', '-q', '--allow-empty', '-m', 'Safe update']);
  const after = repo.git(['rev-parse', 'HEAD']);
  for (const [name, event] of [
    ['push', { ref: 'refs/heads/main', before: repo.base, after }],
    ['push', { ref: 'refs/heads/release', before: repo.base, after }],
    ['pull_request', { pull_request: { base: { sha: repo.base }, head: { sha: after } } }],
  ]) {
    const result = runCi(repo, name, event);
    assert.equal(result.status, 0, result.stderr);
  }
  const missingBase = runCi(repo, 'pull_request', {
    pull_request: { base: { sha: 'f'.repeat(40) }, head: { sha: after } },
  });
  assert.notEqual(missingBase.status, 0);
  assert.match(missingBase.stderr, /Git privacy inspection failed/);
});

test('main pushes cannot use fetched main at the new head as an empty privacy range', (t) => {
  const repo = fixture(t);
  repo.git(['config', 'committer.email', 'contributor@example.invalid']);
  repo.git(['commit', '-q', '--allow-empty', '-m', 'Unsafe main update']);
  const after = repo.git(['rev-parse', 'HEAD']);
  repo.git(['update-ref', 'refs/remotes/origin/main', after]);
  for (const before of [repo.base, '0'.repeat(40), 'f'.repeat(40), after]) {
    const result = runCi(repo, 'push', { ref: 'refs/heads/main', before, after });
    assert.notEqual(result.status, 0, `Main boundary ${before} must not pass`);
  }
});

test('effective identities require explicit no-reply author and committer addresses', (t) => {
  const repo = fixture(t);
  assert.doesNotThrow(() => assertCurrentIdentity(repo));
  for (const variable of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) {
    assert.throws(
      () =>
        assertCurrentIdentity({
          ...repo,
          env: { ...repo.env, [variable]: 'developer@workstation.example.invalid' },
        }),
      /no-reply email is required/,
    );
  }
  repo.git(['config', '--unset', 'user.email']);
  assert.throws(() => assertCurrentIdentity(repo), /Git privacy inspection failed/);
});

test('public bot identities remain valid while hostname names and attribution emails are blocked', () => {
  for (const [name, email] of [
    ['GitHub', 'noreply@github.com'],
    ['Copilot App', '223556219+Copilot@users.noreply.github.com'],
    ['github-actions[bot]', '41898282+github-actions[bot]@users.noreply.github.com'],
  ])
    assert.doesNotThrow(() => assertSafeIdentity(name, email, 'Fixture'));
  assert.throws(
    () =>
      assertSafeIdentity(
        'workstation.example.invalid',
        'maintainer@users.noreply.github.com',
        'Fixture',
      ),
    /not a hostname/,
  );
  assert.throws(
    () =>
      assertSafeIdentity('Maintainer', 'maintainer@users.noreply.github.com.invalid', 'Fixture'),
    /no-reply email/,
  );
  assert.doesNotThrow(() =>
    assertMessage('Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>'),
  );
  assert.throws(
    () => assertMessage('Co-authored-by: Contributor <contributor@example.invalid>'),
    /non-no-reply email/,
  );
});

test('commit ranges inspect actual author, committer and message rather than current config', (t) => {
  for (const field of ['author.email', 'committer.email', 'message']) {
    const repo = fixture(t);
    if (field !== 'message') repo.git(['config', field, 'developer@workstation.example.invalid']);
    repo.git([
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      field === 'message'
        ? 'Update\n\nSigned-off-by: Contributor <contributor@example.invalid>'
        : 'Update',
    ]);
    if (field !== 'message') repo.git(['config', '--unset', field]);
    assert.doesNotThrow(() => assertCurrentIdentity(repo));
    assert.throws(
      () => assertCommitRange(repo.base, repo.git(['rev-parse', 'HEAD']), repo),
      /no-reply email/,
    );
  }
});

test('pre-push checks every outgoing ref, including non-HEAD commits on new branches', (t) => {
  const repo = fixture(t);
  repo.git(['config', 'author.email', 'developer@workstation.example.invalid']);
  repo.git(['commit', '-q', '--allow-empty', '-m', 'Unsafe existing fixture']);
  const unsafe = repo.git(['rev-parse', 'HEAD']);
  repo.git(['config', '--unset', 'author.email']);
  repo.git(['switch', '-q', '-c', 'safe', repo.base]);
  repo.git(['commit', '-q', '--allow-empty', '-m', 'Safe fixture']);
  const safe = repo.git(['rev-parse', 'HEAD']);
  const zero = '0'.repeat(40);
  assert.equal(
    assertOutgoing(`refs/heads/safe ${safe} refs/heads/safe ${zero}\n`, 'origin', repo),
    1,
  );
  assert.throws(
    () =>
      assertOutgoing(`refs/heads/unsafe ${unsafe} refs/heads/unsafe ${unsafe}\n`, 'origin', repo),
    /no-reply email/,
  );
  assert.throws(
    () =>
      assertOutgoing(
        `refs/heads/safe ${safe} refs/heads/safe ${repo.base}\nrefs/heads/unsafe ${unsafe} refs/heads/unsafe ${zero}\n`,
        'origin',
        repo,
      ),
    /no-reply email/,
  );
  assert.equal(
    assertOutgoing(`refs/heads/old ${zero} refs/heads/old ${unsafe}\n`, 'origin', repo),
    0,
  );
});

test('installed local hooks reject unsafe author overrides and trailers before creating a commit', (t) => {
  const repo = fixture(t);
  writeFileSync(join(repo.cwd, 'package.json'), '{"name":"grounding-evals"}\n');
  cpSync(resolve(__dirname, '../.githooks'), join(repo.cwd, '.githooks'), { recursive: true });
  for (const hook of ['pre-commit', 'commit-msg', 'pre-push'])
    chmodSync(join(repo.cwd, '.githooks', hook), 0o644);
  mkdirSync(join(repo.cwd, 'tools'));
  copyFileSync(
    join(__dirname, 'check-commit-metadata.cjs'),
    join(repo.cwd, 'tools/check-commit-metadata.cjs'),
  );
  installHooks(repo);
  assert.equal(repo.git(['config', '--local', '--get', 'user.useConfigOnly']), 'true');
  assert.equal(repo.git(['config', '--local', '--get', 'core.hooksPath']), '.githooks');
  for (const args of [
    ['--author', 'Contributor <contributor@example.invalid>', '-m', 'Unsafe author'],
    ['-m', 'Unsafe trailer\n\nCo-authored-by: Contributor <contributor@example.invalid>'],
  ]) {
    const result = spawnSync('git', ['commit', '--allow-empty', ...args], {
      cwd: repo.cwd,
      env: repo.env,
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0, 'Unsafe metadata must prevent commit creation');
    assert.match(result.stderr, /no-reply email/);
    assert.equal(repo.git(['rev-parse', 'HEAD']), repo.base);
  }
  repo.git(['commit', '-q', '--allow-empty', '-m', 'Safe commit']);
  assert.equal(assertCommitRange(repo.base, repo.git(['rev-parse', 'HEAD']), repo), 1);
});

test('hook installation refuses to replace an existing hooks configuration', (t) => {
  const repo = fixture(t);
  writeFileSync(join(repo.cwd, 'package.json'), '{"name":"grounding-evals"}\n');
  cpSync(resolve(__dirname, '../.githooks'), join(repo.cwd, '.githooks'), { recursive: true });
  repo.git(['config', '--local', 'core.hooksPath', 'existing-hooks']);
  assert.throws(() => installHooks(repo), /existing hooksPath/);
  assert.equal(repo.git(['config', '--local', '--get', 'core.hooksPath']), 'existing-hooks');
});

test('the installed pre-push hook stops an unsafe non-HEAD branch before the remote is updated', (t) => {
  const repo = fixture(t);
  const remote = mkdtempSync(join(tmpdir(), 'benchmark-metadata-remote-'));
  t.after(() => rmSync(remote, { recursive: true, force: true }));
  repo.git(['init', '-q', '--bare', remote]);
  repo.git(['remote', 'add', 'origin', remote]);
  repo.git(['push', '-q', 'origin', `${repo.base}:refs/heads/main`]);
  repo.git(['config', 'committer.email', 'developer@workstation.example.invalid']);
  repo.git(['commit', '-q', '--allow-empty', '-m', 'Unsafe existing fixture']);
  repo.git(['branch', 'unsafe']);
  repo.git(['config', '--unset', 'committer.email']);
  repo.git(['switch', '-q', '-c', 'safe', repo.base]);
  writeFileSync(join(repo.cwd, 'package.json'), '{"name":"grounding-evals"}\n');
  cpSync(resolve(__dirname, '../.githooks'), join(repo.cwd, '.githooks'), { recursive: true });
  mkdirSync(join(repo.cwd, 'tools'));
  copyFileSync(
    join(__dirname, 'check-commit-metadata.cjs'),
    join(repo.cwd, 'tools/check-commit-metadata.cjs'),
  );
  installHooks(repo);
  const result = spawnSync('git', ['push', 'origin', 'unsafe'], {
    cwd: repo.cwd,
    env: repo.env,
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /committer: a GitHub no-reply email/);
  assert.equal(repo.git(['ls-remote', '--heads', 'origin', 'unsafe']), '');
});

test('CI entry point validates the exact pull-request and push event heads', (t) => {
  const repo = fixture(t);
  repo.git(['config', 'committer.email', 'developer@workstation.example.invalid']);
  repo.git(['commit', '-q', '--allow-empty', '-m', 'Unsafe fixture']);
  const unsafe = repo.git(['rev-parse', 'HEAD']);
  for (const [name, event] of [
    ['pull_request', { pull_request: { base: { sha: repo.base }, head: { sha: unsafe } } }],
    ['push', { ref: 'refs/heads/release', before: '0'.repeat(40), after: unsafe }],
    ['push', { ref: 'refs/heads/main', before: repo.base, after: unsafe }],
  ]) {
    const result = runCi(repo, name, event);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /committer: a GitHub no-reply email/);
    assert.doesNotMatch(result.stderr, /workstation\.example\.invalid/);
  }
});
