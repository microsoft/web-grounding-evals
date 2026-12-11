// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chmodSync, existsSync, readFileSync, realpathSync } = require('node:fs');
const { resolve } = require('node:path');

const NO_REPLY =
  /^(?:(?:[1-9]\d*\+)?[a-z\d][a-z\d-]*(?:\[bot\])?@users\.noreply\.github\.com|noreply@github\.com)$/i;
const OBJECT_ID = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;
const ZERO_ID = /^0+$/;

function git(args, { cwd = process.cwd(), env = process.env } = {}) {
  try {
    return execFileSync('git', args, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd();
  } catch {
    // Git failures can echo the rejected identity, so do not forward their stderr.
    throw new Error(
      'Git privacy inspection failed; check repository access, explicit identity configuration and fetched base refs.',
    );
  }
}

function assertSafeIdentity(name, email, label) {
  assert.ok(
    name && !/[@<>\r\n]|\b[a-z\d][a-z\d-]*(?:\.[a-z\d][a-z\d-]*)+\b/i.test(name),
    `${label}: use an explicit public name or GitHub handle, not a hostname or email.`,
  );
  assert.ok(
    NO_REPLY.test(email),
    `${label}: a GitHub no-reply email is required; unsafe values are not printed.`,
  );
}

function assertCurrentIdentity(options) {
  for (const kind of ['AUTHOR', 'COMMITTER']) {
    const identity = git(['-c', 'user.useConfigOnly=true', 'var', `GIT_${kind}_IDENT`], options);
    const parsed = identity.match(/^(.+) <([^<>]+)> \d+ [+-]\d{4}$/);
    assert.ok(parsed, `Cannot parse effective ${kind.toLowerCase()} identity.`);
    assertSafeIdentity(parsed[1], parsed[2], `Effective ${kind.toLowerCase()}`);
  }
}

function assertMessage(message) {
  for (const address of message.match(/[^\s<>]+@[^\s<>]+/g) ?? []) {
    assert.ok(
      NO_REPLY.test(address),
      'Commit message contains a non-no-reply email, including possible attribution trailers.',
    );
  }
}

function assertCommitRange(base, head, options) {
  assert.ok(
    OBJECT_ID.test(base) && OBJECT_ID.test(head),
    'Commit boundaries must be full object IDs.',
  );
  const output = git(['rev-list', '--max-count=1001', `${base}..${head}`], options);
  const commits = output ? output.split('\n') : [];
  assert.ok(
    commits.length <= 1000,
    'Commit privacy range exceeds 1,000 commits; review a bounded release range.',
  );
  for (const commit of commits) {
    const fields = git(
      ['show', '-s', '--no-show-signature', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B', commit],
      options,
    ).split('\0');
    assert.equal(fields.length, 5, 'Unexpected commit metadata shape.');
    assertSafeIdentity(fields[0], fields[1], `Commit ${commit}: author`);
    assertSafeIdentity(fields[2], fields[3], `Commit ${commit}: committer`);
    assertMessage(fields[4]);
  }
  return commits.length;
}

function assertOutgoing(input, remote, options) {
  assert.ok(/^[a-z\d][a-z\d._-]*$/i.test(remote), 'Expected a named Git remote.');
  let checked = 0;
  for (const line of input.split(/\r?\n/).filter(Boolean)) {
    const fields = line.trim().split(/\s+/);
    assert.equal(fields.length, 4, 'Unexpected pre-push input.');
    const [, head, , previous] = fields;
    assert.ok(OBJECT_ID.test(head) && OBJECT_ID.test(previous), 'Invalid pre-push object IDs.');
    if (ZERO_ID.test(head)) continue;
    const base = git(['merge-base', `refs/remotes/${remote}/main`, head], options);
    checked += assertCommitRange(base, head, options);
  }
  return checked;
}

function installHooks(options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd());
  assert.ok(
    realpathSync(git(['rev-parse', '--show-toplevel'], options)) === realpathSync(cwd),
    'Install privacy hooks from the standalone repository root, not its private source-mirror subdirectory.',
  );
  assert.equal(
    JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8')).name,
    'grounding-evals',
  );
  assertCurrentIdentity(options);
  const hooks = ['pre-commit', 'commit-msg', 'pre-push'];
  for (const hook of hooks)
    assert.ok(existsSync(resolve(cwd, '.githooks', hook)), `Missing privacy hook: ${hook}`);
  const configured = git(['config', '--default', '', '--get', 'core.hooksPath'], options);
  if (configured) {
    assert.ok(
      configured === '.githooks',
      'An existing hooksPath is configured; integrate the privacy checks without replacing existing hooks.',
    );
  } else {
    const defaultHooks = git(['rev-parse', '--git-path', 'hooks'], options);
    for (const hook of hooks)
      assert.ok(
        !existsSync(resolve(cwd, defaultHooks, hook)),
        'Existing Git hooks found; integrate privacy checks without replacing them.',
      );
  }
  for (const hook of hooks) chmodSync(resolve(cwd, '.githooks', hook), 0o755);
  git(['config', '--local', 'user.useConfigOnly', 'true'], options);
  git(['config', '--local', 'core.hooksPath', '.githooks'], options);
}

function main(args) {
  if (args.length === 1 && args[0] === '--identity') assertCurrentIdentity();
  else if (args.length === 1 && args[0] === '--install-hooks') installHooks();
  else if (args.length === 2 && args[0] === '--message')
    assertMessage(readFileSync(args[1], 'utf8'));
  else if (args.length === 3 && args[0] === '--range') assertCommitRange(args[1], args[2]);
  else if (args.length === 2 && args[0] === '--pre-push')
    assertOutgoing(readFileSync(0, 'utf8'), args[1]);
  else if (args.length === 1 && args[0] === '--ci') {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    if (process.env.GITHUB_EVENT_NAME === 'pull_request')
      assertCommitRange(event.pull_request.base.sha, event.pull_request.head.sha);
    else if (process.env.GITHUB_EVENT_NAME === 'push') {
      assert.ok(
        OBJECT_ID.test(event.before) && OBJECT_ID.test(event.after),
        'Push boundaries must be full object IDs.',
      );
      assert.ok(
        /^refs\/(?:heads|tags)\/.+/.test(event.ref ?? ''),
        'Expected a pushed branch or tag ref.',
      );
      if (ZERO_ID.test(event.after)) return;
      if (event.ref === 'refs/heads/main') {
        // Fetched main already points at after; it cannot anchor its own privacy check.
        assert.ok(
          !ZERO_ID.test(event.before) && event.before !== event.after,
          'Main pushes require a distinct existing pre-push commit boundary.',
        );
        assertCommitRange(event.before, event.after);
      } else {
        // A rewritten branch's before commit need not exist in a fresh checkout.
        assertOutgoing(`${event.ref} ${event.after} ${event.ref} ${event.before}`, 'origin');
      }
    } else throw new Error('Unsupported event for commit metadata validation.');
  } else
    throw new Error(
      'Usage: check-commit-metadata.cjs --identity|--install-hooks|--message <file>|--range <base-sha> <head-sha>|--pre-push <remote>|--ci',
    );
  console.log('PASS: commit metadata privacy check.');
}

module.exports = {
  assertSafeIdentity,
  assertCurrentIdentity,
  assertMessage,
  assertCommitRange,
  assertOutgoing,
  installHooks,
};
if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
