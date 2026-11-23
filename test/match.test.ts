import { expect, test } from 'bun:test';
import { allow, analyze, check, deny, matchRule, type Decision, type Tri } from '#src/index.ts';

// A gate that maps invocations to actions of its own matches them with `matchRule`, outside any policy.

test.each<[string, string, Tri]>([
  ['gh pr merge', 'gh pr merge 12 --squash', 2],
  ['gh pr merge', 'gh -R o/r pr merge 12', 2],
  ['gh pr merge', 'gh pr view 12', 0],
  ['git push', 'sudo git push origin main', 2],
  ['git push', '$tool push', 1],
  ['gh pr view|list', 'gh pr list', 2],
  // A word git doesn't know may be an alias of any command.
  ['git push', 'git -c alias.p=push p --force', 1],
  ['git push', 'git p --force', 1],
  ['git stash drop', 'git stash frob', 0],
  ['gh pr merge', 'gh frob', 0],
  // Where the filesystem ignores case, or on Windows, another spelling of the name runs the program.
  ['git push', 'GIT push --force', 1],
  ['git push', 'git.exe push', 1],
  ['rm', 'RM.EXE -rf /', 1],
  ['git push', 'GIT pull', 0],
])('%s matches `%s`: %p', (command, source, expected) => {
  const analysis = analyze(source, { cwd: '/repo' });
  const best = Math.max(0, ...analysis.invocations.map((invocation) => matchRule(deny(command), invocation, analysis)));
  expect(best).toBe(expected);
});

test.each<[string, Decision]>([
  ['install -m644 x ~/.bashrc', 'ask'],
  ['iconv -o ~/.bashrc x', 'ask'],
  ['someunknowntool --out ~/.bashrc', 'ask'],
  ['echo hi > src/x', 'allow'],
])('a program with no spec may write any file a write rule names: `%s` → %s', (source, expected) => {
  const policy = { rules: [deny({ writes: ['/home/me/.*', '/home/me/.*/**'] })], default: 'allow' as const };
  // A rule that only may match asks.
  expect(check(source, policy, { cwd: '/home/me/proj', env: { HOME: '/home/me' } }).decision).toBe(expected);
});

test.each<[string, Decision]>([
  ['rm ../../../etc/x.log', 'ask'],
  ['rm /var/log/syslog.log', 'ask'],
  ['rm ~/.config/x.log', 'ask'],
  ['rm logs/x.log', 'allow'],
])("an allow rule's relative `**` glob matches no path outside the start: `%s` → %s", (source, expected) => {
  const policy = { default: 'ask' as const, rules: [allow('rm', { args: ['**/*.log'] })] };
  expect(check(source, policy, { cwd: '/home/u/proj', env: { HOME: '/home/u' } }).decision).toBe(expected);
});
