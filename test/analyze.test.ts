import { describe, expect, test } from 'bun:test';
import { huskyFiles } from '#src/husky.ts';
import { allow, analyze, ask, check, checkAsync, covers, deny, recommended, snapshot, type Arg, type Effect } from '#src/index.ts';
import { listing } from './listing.ts';

const values = (args: Arg[]) => args.map((arg) => (arg.kind === 'static' ? arg.value : `<${arg.reason}>`));
/** No npm or pnpm config in /repo or above it, as a snapshot records it: npm and pnpm look for theirs up to the root. */
const npmConfigs = { '/repo/.npmrc': null, '/.npmrc': null, '/repo/pnpm-workspace.yaml': null, '/pnpm-workspace.yaml': null };
const only = (source: string) => {
  const { invocations } = analyze(source);
  expect(invocations).toHaveLength(1);
  return invocations[0]!;
};

describe('words', () => {
  test('brace expansion: lists, nesting, sequences, and a lone brace kept', () => {
    expect(values(only('echo a{b,{c,d}}e x{1..3} {a}').argv)).toEqual(['echo', 'abe', 'ace', 'ade', 'x1', 'x2', 'x3', '{a}']);
  });

  test('field splitting splits unquoted expansions only', () => {
    expect(values(only('x="a  b"; echo $x "$x" pre$x').argv.slice(1))).toEqual(['a', 'b', 'a  b', 'prea', 'b']);
    expect(analyze('x="a  b"; echo $x').invocations[0]!.argv).toHaveLength(3);
  });

  test("a dynamic word with a known value that splits may be many words, one that doesn't can't", () => {
    const split = (source: string) => analyze(source).invocations.find((invocation) => invocation.program === 'echo')!.argv[1];
    expect(split('x="a  b"; echo "$(date)"$x')).toMatchObject({ kind: 'dynamic', split: true });
    expect(split('x=ab; echo "$(date)"$x "$x"')).toMatchObject({ kind: 'dynamic', split: false });
  });

  test('braces Bash and the parser read differently are dynamic; a } closes one only after a comma', () => {
    expect(values(only('echo {a}s,d}e x{a,[}b}y {a,b}}').argv)).toEqual(['echo', '<variable>', 'xab}y', 'x[b}y', 'a}', 'b}']);
  });

  test("braces expand before variables: a name runs into a brace's alternatives", () => {
    const source = 'x=X; xa=A; xb=B; xac=AC; x1=ONE; echo $x{a,b} {p,q}$x{a,b} {$x{a,b},c}c $x{1..1} $x{a}';
    expect(values(only(source).argv)).toEqual(['echo', 'A', 'B', 'pA', 'pB', 'qA', 'qB', 'AC', '<variable>', 'cc', 'ONE', 'X{a}']);
    // A `$` a brace puts before a quote is text: `$'…'` and `$"…"` were read before braces.
    expect(values(only(`echo {$,}'s',d}e {x,$}"t" {$'u',v}`).argv)).toEqual(['echo', '$s,d}e', 's,d}e', 'xt', '$t', 'u', 'v']);
  });

  test("a $ that starts no expansion keeps the word from splitting, a quoted or escaped one doesn't", () => {
    expect(values(only('x="a  b"; echo $x-$ $x"$" $x\\$').argv)).toEqual(['echo', 'a  b-$', 'a', 'b$', 'a', 'b$']);
    // Unless an unquoted expansion comes after it.
    expect(values(only('x="a  b"; echo $x$/"$x" $x$/$x').argv)).toEqual(['echo', 'a  b$/a  b', 'a', 'b$/a', 'b']);
  });

  test('an unquoted known value with a pattern is a glob; an assignment removes the quotes in one', () => {
    expect(values(only(`x='*'; y=a['q']"b"; echo $x "$x" "$y"`).argv)).toEqual(['echo', '<glob>', '*', 'a[q]b']);
  });

  test('an unquoted empty expansion is no word, a quoted one is an empty word', () => {
    expect(values(only('e=; echo $e "$e" end').argv)).toEqual(['echo', '', 'end']);
  });

  test('globs, positionals and substitutions are dynamic', () => {
    const [date, echo] = analyze('echo *.ts "$1" $(date)').invocations;
    expect(date!.program).toBe('date');
    expect(values(echo!.argv)).toEqual(['echo', '<glob>', '<positional>', '<substitution>']);
  });

  test("$'…': \\c takes the backslash after it, and what isn't ASCII or UTF-8 is only known at run time", () => {
    expect(values(only("echo $'\\c\\x{41}' $'\\c\\\\x' $'\\x{41}\\u0041\\xc3\\xa9'").argv)).toEqual(['echo', '\x1cx{41}', '\x1cx', 'AAé']);
    expect(values(only("ls $'a\\c?b' $'-\\c?r\\x{41}'").argv)).toEqual(['ls', 'a\x7fb', '-\x7frA']);
    expect(values(only("echo $'\\u00e9' $'\\U0001F600' $'\\xff' $'\\377'").argv)).toEqual(['echo', ...Array(4).fill('<variable>')]);
  });
});

describe('options', () => {
  test('values attached, separate, after = and in clusters', () => {
    const { options } = only('tail -n5 --bytes 10 -fn 3 file');
    expect(options['--lines']).toEqual([
      { kind: 'static', value: '5' },
      { kind: 'static', value: '3' },
    ]);
    expect(options['--bytes']).toEqual([{ kind: 'static', value: '10' }]);
    expect(options['--follow']).toEqual([true]);
  });

  test('an ambiguous abbreviation stays unknown, as git rejects it', () => {
    const invocation = only('git push --forc origin');
    expect(invocation.unknownOptions).toEqual(['--forc']);
    expect(invocation.options['--force']).toBeUndefined();
  });

  test('POSIX programs stop reading options at the first positional', () => {
    const [sudo, rm] = analyze('sudo -u root rm -rf x').invocations;
    expect(Object.keys(sudo!.options)).toEqual(['--user']);
    expect(Object.keys(rm!.options).sort()).toEqual(['--force', '--recursive']);
    expect(rm!.via).toEqual(['sudo']);
  });

  test('a program without a spec gets its clusters split', () => {
    const invocation = only('cowsay -ab --cd=1 hi');
    expect(invocation.specified).toBe(false);
    expect(invocation.unknownOptions).toEqual(['-a', '-b', '--cd']);
  });

  test('gh finds its subcommand as cobra does: a flag before it takes the next word unless it is a known boolean', () => {
    for (const source of ['gh -R o/r pr merge 1', 'gh pr -R o/r merge 1', 'gh pr merge --repo=o/r 1']) {
      const invocation = only(source);
      expect(invocation.subcommands).toEqual(['pr', 'merge']);
      expect(values(invocation.options['--repo'] as Arg[])).toEqual(['o/r']);
      expect(values(invocation.positionals)).toEqual(['1']);
    }
    expect(only('gh pr ls').subcommands).toEqual(['pr', 'list']);
    // `--foo` takes `pr`, so `merge` is the command: an alias or an extension, if anything.
    const unknown = only('gh --foo pr merge');
    expect(unknown.subcommands).toEqual([]);
    expect(unknown.unknownSubcommand).toEqual({ kind: 'static', value: 'merge' });
    expect(unknown.effects).toContain('exec:arbitrary');
  });

  test('each subcommand is named as itself, and an alias as its subcommand', () => {
    for (const [source, subcommands] of [
      ['git revert HEAD', ['revert']],
      ['git annotate f', ['annotate']],
      ['git stash clear', ['stash', 'clear']],
      ['git stash save x', ['stash', 'save']],
      ['git remote rm o', ['remote', 'remove']],
      ['npm unpublish x', ['unpublish']],
      ['npm clean-install', ['ci']],
      ['npm tst', ['test']],
      ['npm add x', ['install']],
    ] satisfies [string, string[]][])
      expect([source, only(source).subcommands]).toEqual([source, subcommands]);
  });

  test('gh reads files given to it, writes where it downloads, and runs git clone with the flags after --', () => {
    expect(values(only('gh api repos/o/r -F a=@notes.md -F b=c -F c=@-').reads)).toEqual(['notes.md']);
    expect(values(only('gh release create v1 a.zip b.zip --notes-file notes.md').reads)).toEqual(['notes.md', 'a.zip', 'b.zip']);
    expect(values(only('gh release download v1 -D out').writes)).toEqual(['out']);
    const copy = only('gh codespace cp remote:a b.txt');
    expect(values(copy.writes)).toEqual(['b.txt']);
    expect(values(only('gh codespace cp a.txt remote:b').reads)).toEqual(['a.txt']);
    expect(only('gh codespace cp -- -S prog remote:a b').effects).toContain('exec:arbitrary');
    const [, git] = analyze('gh repo clone o/r dir -- --depth 1').invocations;
    expect(values(git!.argv)).toEqual(['git', 'clone', 'dir', '--depth', '1', 'o/r']);
    expect(git!.via).toEqual(['gh']);
  });

  test('ln with one operand links under its name here; -S alone makes a backup', () => {
    expect(values(only('ln -f sub/package.json').writes)).toEqual(['.', './package.json']);
    expect(values(only('cp -S .json e package').writes)).toEqual([
      'package',
      'package/e',
      'package.json',
      '<placeholder>',
      'package/e.json',
      '<placeholder>',
    ]);
    expect(values(only('cp --backup=simple -S .json e package').writes)).toEqual([
      'package',
      'package/e',
      'package.json',
      'package/e.json',
    ]);
    expect(values(only('mv -b -S /x a b').writes)).toContain('b~');
    expect(only('git checkout v1.2.3').options['--force']).toBeUndefined();
    expect(only('git checkout README.md').options['--force']).toEqual([true]);
    expect(values(only('git stash push --pathspec-from-file=list --pathspec-file-nul').reads)).toEqual(['list']);
    const xxd = only('xxd -ps .env out');
    expect(values(xxd.reads)).toContain('.env');
    expect(values(xxd.writes)).toEqual(['out']);
    expect(values(only('cp --backup=none -S .json e package').writes)).toEqual(['package', 'package/e']);
  });

  test("sed -i's backup and cp --parents write where the path leads", () => {
    expect(values(only("sed -i'/home/me/.bash*' s/x/y/ rc").writes)).toEqual(['rc', '/home/me/.bashrc']);
    expect(values(only("sed --in-place='../bak_*' s/x/y/ rc").writes)).toEqual(['rc', '../bak_rc']);
    expect(values(only('sed -i.orig s/x/y/ sub/rc').writes)).toEqual(['sub/rc', 'sub/rc.orig']);
    expect(only("sed -i'b_*' s/x/y/ sub/rc").writes[1]?.kind).toBe('dynamic');
    expect(values(only('cp --parents ../../s/f d').writes)).toEqual(['d', 'd/../../s/f']);
  });

  test('SHELL is sensitive, and unshare or chroot with no command runs a shell no one sees', () => {
    expect(analyze('SHELL=x/bash flock lk -c "echo hi"').findings.map((finding) => finding.kind)).toContain('sensitive-variable');
    expect(only('unshare -r').effects).toContain('exec:arbitrary');
    expect(only('chroot /').effects).toContain('exec:arbitrary');
    expect(analyze('unshare -r true').invocations[0]!.effects).not.toContain('exec:arbitrary');
  });

  test('tar, curl, wget, rsync, zip and dd name what they run, write and read', () => {
    const effects = (source: string) => only(source).effects;
    const writes = (source: string) => values(only(source).writes);
    const reads = (source: string) => values(only(source).reads);
    expect(effects("tar xf a.tar --to-com='touch m'")).toContain('exec:arbitrary');
    expect(effects("tar cfI d.tar 'touch m' a.tar")).toContain('exec:arbitrary');
    expect(effects("tar xIf 'touch m' a.tar")).toContain('exec:arbitrary');
    expect(effects('tar -cf c.tar a.tar --checkpoint=1 --checkpoint-act=exec=x')).toContain('exec:arbitrary');
    expect(effects('tar -cf localhost:e.tar a.tar')).toEqual(expect.arrayContaining(['network', 'exec:arbitrary']));
    expect(effects('tar -cf a.tar --totals src')).toContain('exec:arbitrary');
    expect(writes('tar -cf a.tar --index-file=g/x src')).toContain('g/x');
    expect(writes('tar -g g/snap -cf a.tar src')).toContain('g/snap');
    expect(writes('tar --delete -f a2.tar x')).toContain('a2.tar');
    expect(writes('tar rf a2.tar x')).toContain('a2.tar');
    expect(reads('tar -X ex -cf a.tar src')).toContain('ex');
    expect(reads('tar -tf a.tar')).toEqual(['a.tar']);
    expect(effects('tar -tf a.tar')).not.toContain('exec:arbitrary');
    expect(writes('curl --dump-h h/dh file:///x')).toContain('h/dh');
    expect(writes('curl --libcurl lc --stderr se file:///x')).toEqual(['lc', 'se']);
    expect(writes("curl -w '%output{h/w1}x' file:///x")).toEqual(['h/w1']);
    expect(only('curl -s -o /dev/null -w @.ssh/id_rsa file:///x').effects).toContain('secrets:read');
    expect(reads('curl -H @hdr -d @body --data-urlencode n@enc -F f=@up file:///x').sort()).toEqual(['body', 'enc', 'hdr', 'up']);
    expect(reads('curl -n file:///x')).toEqual(['~/.netrc']);
    expect(effects('curl -K c.rc file:///x')).toContain('exec:arbitrary');
    expect(effects('curl -sL file:///x')).toEqual(['network']);
    expect(effects('wget --use-a=/usr/bin/touch http://h/')).toContain('exec:arbitrary');
    expect(effects('wget --config=w.rc http://h/')).toContain('exec:arbitrary');
    expect(writes('wget --save-cookies ck --rejected-log rl http://h/')).toEqual(expect.arrayContaining(['ck', 'rl']));
    expect(writes('rsync --write-batch=b a/ c/')).toEqual(expect.arrayContaining(['b', 'b.sh']));
    expect(reads('rsync -a a/ c/')).toEqual(['a/']);
    expect(effects('rsync --remove-source-files a/ c/')).toContain('fs:delete');
    expect(effects('rsync --frobnicate a/ c/')).toContain('exec:arbitrary');
    expect(effects('zip --test --unzip-command=x a.zip f')).toContain('exec:arbitrary');
    expect(effects('zip -m a.zip f')).toContain('fs:delete');
    expect(writes('dd if=a of="$f"')).toEqual(['<variable>']);
    expect(writes('dd if=a of=~/.bashrc').length).toBe(1);
    for (const name of ['TAR_OPTIONS', 'RSYNC_RSH', 'WGETRC', 'CURL_HOME', 'ZIPOPT'])
      expect(analyze(`${name}=x true`).findings.map((finding) => finding.kind)).toContain('sensitive-variable');
  });

  test('enable of a name that is no builtin loads a shared object, unless it only prints or deletes', () => {
    const kinds = (source: string) => analyze(source).findings.map((finding) => finding.kind);
    expect(kinds('enable ./evil.so')).toContain('loads-code');
    expect(kinds('enable -n evil')).toContain('loads-code');
    expect(kinds('enable -p evil')).not.toContain('loads-code');
    expect(kinds('enable -n echo')).not.toContain('loads-code');
  });

  test("a temporary assignment doesn't take the variable's case attribute", () => {
    const echoed = (source: string) => analyze(source).invocations.find((invocation) => invocation.program === 'echo')!.argv[1];
    expect(echoed("declare -u x; x=ab eval 'echo $x'")!.kind).toBe('dynamic');
    expect(echoed('declare -u x; x=ab export x; echo $x')!.kind).toBe('dynamic');
    expect(echoed('declare -l x; f() { x=CD; echo $x; }; x=AB f')!.kind).toBe('dynamic');
    expect(echoed('declare -u x; x=ab; echo $x')).toEqual({ kind: 'static', value: 'AB' });
  });

  test('flock -c and script -c run their code with SHELL as the environment passes it, else /bin/sh', () => {
    const kinds = (source: string, env?: Record<string, string>) => analyze(source, { env }).findings.map((finding) => finding.kind);
    expect(kinds('flock lk -c "printf f7"', { SHELL: '/usr/bin/fish' })).toContain('dynamic-script');
    expect(kinds('script -qc "printf f7" /dev/null', { SHELL: '/usr/bin/fish' })).toContain('dynamic-script');
    expect(kinds('export SHELL; flock lk -c "printf f7"')).toContain('dynamic-script');
    expect(kinds('flock lk -c "printf f7"')).toEqual([]);
    expect(kinds('flock lk -c "printf f7"', { SHELL: '/bin/bash' })).toEqual([]);
    expect(analyze('flock lk -c "printf f7"').invocations.map((invocation) => invocation.program)).toEqual(['flock', 'printf']);
  });

  test("find takes - and a first , as paths, and uniq's +N is no file", () => {
    expect(values(only('find - ../victim -delete').writes)).toEqual(['-', '../victim']);
    expect(values(only('find , ../victim -delete').writes)).toEqual([',', '../victim']);
    expect(values(only('uniq +1 in ../out').writes)).toEqual(['../out']);
  });

  test('script logs to typescript without a file', () => {
    const [script] = analyze('script -qc ls').invocations;
    expect(values(script!.writes)).toEqual(['typescript']);
    expect(values(analyze('script -qc ls log').invocations[0]!.writes)).toEqual(['log']);
  });

  test('source of an unseen file and a mapfile -C callback leave the working directory unknown', () => {
    for (const source of ['. <(echo "cd d"); touch y', 'source ./env.sh; touch y', "mapfile -C 'cd ..; :' -c 1 < f; touch y"]) {
      const touch = analyze(source, { cwd: '/repo' }).invocations.find((invocation) => invocation.program === 'touch');
      expect([source, touch?.cwd]).toEqual([source, undefined]);
    }
  });

  test('enable -p and -d turn no builtin off', () => {
    for (const source of ['enable -n -p printf; printf -v x touch', 'enable -n -d printf; printf -v x touch']) {
      const printf = analyze(source).invocations.find((invocation) => invocation.program === 'printf');
      expect([source, printf?.kind]).toEqual([source, 'builtin']);
    }
  });

  test('a builtin enable -n turned off on one path only runs as the builtin or the program after it', () => {
    const { invocations } = analyze('[ -t 0 ] && enable -n cd; cd /etc; echo x > passwd', { cwd: '/repo' });
    expect(invocations.filter((invocation) => invocation.program === 'cd').map((invocation) => invocation.kind)).toEqual([
      'builtin',
      'external',
    ]);
    expect(invocations.find((invocation) => invocation.program === 'echo')?.cwd).toBeUndefined();
    // `declare x=rm` may have run, or not: `$x` is echo or rm.
    const both = analyze('if [ -t 0 ]; then enable -n declare; fi; x=echo; declare x=rm; $x -rf /');
    expect(both.invocations.some((invocation) => invocation.program === 'echo')).toBe(false);
    expect(both.findings.map((finding) => finding.kind)).toContain('dynamic-command');
    // Turned off on every path, it's the program.
    const off = analyze('if [ -t 0 ]; then enable -n cd; else enable -n cd; fi; cd /etc').invocations;
    expect(off.filter((invocation) => invocation.program === 'cd').map((invocation) => invocation.kind)).toEqual(['external']);
  });

  test('jobs -x runs the rest as a command in this shell, a jobspec among its words only known at run time', () => {
    const { invocations } = analyze('jobs -x -- cd /etc; echo x > passwd; jobs -x kill %1', { cwd: '/repo' });
    // cd moves this shell, as it does without jobs -x: not to the project any more.
    expect(invocations.find((invocation) => invocation.program === 'cd')?.kind).toBe('builtin');
    expect(invocations.find((invocation) => invocation.program === 'echo')?.cwd).not.toBe('/repo');
    expect(invocations.find((invocation) => invocation.program === 'kill')?.argv[1]).toMatchObject({ kind: 'dynamic' });
    // Without -x, it lists jobs.
    expect(analyze('jobs -l %1').invocations.map((invocation) => invocation.program)).toEqual(['jobs']);
  });

  test('an option that names a file it writes is fs:write', () => {
    expect(analyze('env time -o out echo hi').invocations.find((invocation) => invocation.program === 'time')?.effects).toContain(
      'fs:write',
    );
  });

  test('output-file positionals are writes, not reads', () => {
    for (const source of ['uniq input output', 'xxd -r input output']) {
      const invocation = only(source);
      expect(values(invocation.reads)).toEqual(['input']);
      expect(values(invocation.writes)).toEqual(['output']);
    }

    const vim = only('vim -S startup.vim');
    expect(values(vim.reads)).toEqual(['startup.vim']);
    expect(vim.effects).toContain('exec:file');
  });
});

describe('invocations', () => {
  test('a blank-ending alias reaches past quoted words, but not past an unquoted expansion', () => {
    const argv = (source: string) =>
      values(analyze(`shopt -s expand_aliases\nalias s='cat ' q=sort\n${source}`).invocations.find((i) => i.program === 'cat')!.argv);
    expect(argv("s \\a 'b' q")).toEqual(['cat', 'a', 'b', 'sort']);
    expect(argv('s \\a <(:) q')).toEqual(['cat', 'a', '<substitution>', 'q']);
    expect(argv('s $x q')).toEqual(['cat', '<variable>', 'q']);
  });

  test('shape leaves values out', () => {
    expect(only('git -C repo commit -m "fix it" --amend').shape).toBe('git commit --amend --message=<v> -C=<v>');
  });

  test('code from a string reports the span of the command holding it', () => {
    const source = 'echo ok; bash -c "rm -rf /"';
    const rm = analyze(source).invocations.find((invocation) => invocation.program === 'rm')!;
    expect(source.slice(...rm.span)).toBe('bash -c "rm -rf /"');
    expect(rm.nesting).toEqual(['bash -c']);
  });

  test('a child shell sees exported variables only', () => {
    const echo = analyze('a=1; export b=2; bash -c \'echo "$a" "$b"\'').invocations.find((invocation) => invocation.program === 'echo')!;
    expect(values(echo.argv)).toEqual(['echo', '<variable>', '2']);
  });

  test('a recursive function emits a finding instead of silently stopping', () => {
    const analysis = analyze('f() { f; }; f');
    expect(analysis.findings.map((finding) => finding.kind)).toContain('too-deep');
  });

  test('a pipeline runs in subshells: assignments in it do not last', () => {
    const echo = analyze('x=1; echo | x=2; echo $x').invocations.at(-1)!;
    expect(values(echo.argv)).toEqual(['echo', '1']);
  });

  test('cd is tracked for where commands run', () => {
    const cwd = (source: string) => analyze(source).invocations.at(-1)!.cwd;
    expect(cwd('cd /srv && cd app && ls')).toBe('/srv/app');
    expect(cwd('cd /srv && ls')).toBe('/srv');
    // A cd fails on a directory that isn't there, and the shell stays: after `;`, either may hold.
    expect(cwd('cd /srv; ls')).toBeUndefined();
    expect(cwd('cd /srv && cd app; ls')).toBeUndefined();
    expect(cwd('cd /srv || ls')).toBe('.');
    expect(cwd('! cd /srv && ls')).toBe('.');
    expect(cwd('cd /srv || cd /opt && ls')).toBeUndefined();
    expect(cwd('if cd /srv; then ls; fi')).toBe('/srv');
    expect(cwd('if cd /srv; then :; else ls; fi')).toBe('.');
    expect(cwd('cd "$d" && ls')).toBeUndefined();
  });

  test('a loop is walked until it settles, so a value three iterations away is seen', () => {
    const analysis = analyze('x=ls; y=ls; z=ls; for i in 1 2 3; do $z /; z=$y; y=$x; x=rm; done');
    expect(analysis.invocations.some((invocation) => invocation.program === null)).toBe(true);
  });

  test('deeply nested loops cost little more than shallow ones', () => {
    const plain = 'for a in 1 2; do '.repeat(40) + 'ls $a; ' + 'done; '.repeat(40);
    const reassigning =
      Array.from({ length: 40 }, (_, i) => `y${i}=ls; for a in 1; do $y${i}; y${i}=rm; cd d${i}; `).join('') + 'done; '.repeat(40);
    for (const source of [plain, reassigning]) {
      const start = performance.now();
      const analysis = analyze(source);
      expect(performance.now() - start).toBeLessThan(1000);
      expect(analysis.findings.map((finding) => finding.kind)).not.toContain('too-deep');
    }
  });

  test('xargs appends arguments, so its command may have any option', () => {
    const rm = analyze('xargs rm').invocations[1]!;
    expect(rm.open).toBe(true);
    expect(rm.maybeOptions).toBe(true);
  });

  test('find -- ends the leading options, and the starting points follow', () => {
    const find = analyze('find -H -- a ~/.ssh -delete').invocations[0]!;
    expect(values(find.positionals)).toEqual(['a', '~/.ssh']);
  });

  test('find -exec replaces {} with a placeholder', () => {
    const rm = analyze("find . -exec rm {} ';'").invocations[1]!;
    expect(values(rm.argv)).toEqual(['rm', '<placeholder>']);
  });

  test('reads Git config includes, hooks and package lifecycle scripts from the filesystem', () => {
    const files: Record<string, string> = {
      '/repo/.git': 'gitdir: .git/worktrees/app',
      '/repo/.git/worktrees/app/commondir': '../..',
      '/repo/.git/config': '[include]\n path = extra.conf\n[core]\n hooksPath = /repo/custom-hooks',
      '/repo/.git/extra.conf': '[core]\n pager = cat configured\n',
      '/repo/custom-hooks/pre-commit': 'cat hook',
      '/repo/package.json': JSON.stringify({ scripts: { pretest: 'cat before', test: 'cat run', posttest: 'cat after' } }),
      '/repo/ssh.conf': 'Match exec "cat match"\n',
    };
    const fs = {
      readFile: (path: string) => files[path] ?? null,
      realpath: (path: string) => path,
      readdir: listing(Object.keys(files)),
    };
    const git = analyze('git commit -m x', { cwd: '/repo', fs });
    expect(git.invocations.filter((invocation) => invocation.program === 'cat').map((invocation) => values(invocation.argv))).toEqual([
      ['cat', 'configured'],
      ['cat', 'hook'],
    ]);
    expect(git.findings.some((finding) => finding.kind === 'exec-config')).toBe(true);

    const npm = analyze('npm test', { cwd: '/repo', fs });
    expect(npm.invocations.filter((invocation) => invocation.program === 'cat').map((invocation) => values(invocation.argv))).toEqual([
      ['cat', 'before'],
      ['cat', 'run'],
      ['cat', 'after'],
    ]);

    const ssh = analyze('ssh -F ssh.conf host', { cwd: '/repo', fs });
    expect(ssh.invocations.some((invocation) => invocation.program === 'cat' && values(invocation.argv).includes('match'))).toBe(true);
  });

  test('a ~ path with HOME unknown is never asked of the filesystem', () => {
    const asked: string[] = [];
    const files: Record<string, string> = {
      '/repo/.git/HEAD': 'ref: refs/heads/main\n',
      '/repo/.git/config': '[include]\n\tpath = ~/evil.cfg\n',
    };
    const fs = {
      readFile: (path: string) => (asked.push(path), files[path] ?? null),
      realpath: (path: string) => (asked.push(path), path),
    };
    const { findings } = analyze('git status', { cwd: '/repo', fs });
    expect(asked.filter((path) => path.startsWith('~'))).toEqual([]);
    expect(findings.some((finding) => finding.kind === 'unknown-file' && finding.message.includes('~/evil.cfg'))).toBe(true);
  });

  test('git config is read from whichever directory git takes as the repository', () => {
    const head = 'ref: refs/heads/main\n';
    const evil = '[core]\n\tfsmonitor = cat ran\n';
    const repository = (dir: string, config?: string) => ({
      files: { [`${dir}/HEAD`]: head, ...(config === undefined ? {} : { [`${dir}/config`]: config }) },
      dirs: [`${dir}/objects`, `${dir}/refs`],
    });
    const runs = (source: string, cwd: string, ...parts: { files: Record<string, string>; dirs?: string[] }[]) => {
      const files: Record<string, string> = Object.assign({}, ...parts.map((part) => part.files));
      const dirs = new Set(parts.flatMap((part) => part.dirs ?? []));
      const fs = {
        readFile: (path: string) => files[path] ?? null,
        realpath: (path: string) => (path in files || dirs.has(path) ? path : null),
      };
      const analysis = analyze(source, { cwd, fs });
      return analysis.invocations.some((invocation) => invocation.program === 'cat' && values(invocation.argv).includes('ran'));
    };
    const outer = repository('/repo/.git', evil);
    const made = repository('/repo/made', evil);
    const decoy = { files: { '/repo/made/.git/config': '' } };

    // A directory made to look like a repository, with no `.git` in its path.
    expect(runs('git fetch o', '/repo/made', repository('/repo/.git', ''), made)).toBe(true);
    expect(runs('git fetch o', '/repo/made/objects', repository('/repo/.git', ''), made)).toBe(true);
    expect(runs('git --git-dir=made status', '/repo', repository('/repo/.git', ''), made)).toBe(true);
    expect(runs('git --git-dir made --work-tree . status', '/repo', repository('/repo/.git', ''), made)).toBe(true);
    expect(runs('git --bare log', '/repo/made', repository('/repo/made/.git', ''), made)).toBe(true);
    expect(runs('git -C made fetch o', '/repo', repository('/repo/.git', ''), made)).toBe(true);
    // A `.git` git doesn't take (no HEAD, objects or refs) hides neither the directory it's in nor the ones above.
    expect(runs('git status', '/repo/made', decoy, made)).toBe(true);
    expect(runs('git status', '/repo/sub', { files: { '/repo/sub/.git/config': '' } }, outer)).toBe(true);
    expect(runs('git status', '/repo/sub', { files: { '/repo/sub/.git/HEAD': head } }, outer)).toBe(true);
    expect(runs('git status', '/repo/sub', { files: { '/repo/sub/HEAD': head } }, outer)).toBe(true);
    // One git does take ends the search, with or without a config.
    expect(runs('git status', '/repo/sub', repository('/repo/sub/.git'), outer)).toBe(false);
    expect(runs('git status', '/repo/sub', repository('/repo/sub'), outer)).toBe(false);
    expect(runs('git --git-dir=sub/.git status', '/repo', repository('/repo/sub/.git'), outer)).toBe(false);

    const dynamic = analyze('git --git-dir "$d" status', { cwd: '/repo', fs: { readFile: () => null, realpath: () => null } });
    expect(dynamic.findings.some((finding) => finding.kind === 'exec-config')).toBe(true);
  });

  test('the hooks of core.hooksPath are followed where git is certain to look for them', () => {
    const repository = (config: string, more: Record<string, string> = {}): Record<string, string> => ({
      '/repo/.git/HEAD': 'ref: refs/heads/main\n',
      '/repo/.git/config': config,
      '/repo/hooks/pre-commit': 'cat ran',
      '/repo/hooks/post-index-change': 'cat ran',
      '/home/me/hooks/pre-commit': 'cat ran',
      ...more,
    });
    const result = (source: string, files: Record<string, string>, cwd = '/repo', env: Record<string, string> = {}) => {
      const fs = {
        readFile: (path: string) => files[path] ?? null,
        realpath: (path: string) => path,
        readdir: listing(Object.keys(files)),
      };
      const analysis = analyze(source, { cwd, fs, env });
      const ran = analysis.invocations.some((invocation) => invocation.program === 'cat' && values(invocation.argv).includes('ran'));
      return { ran, asked: analysis.findings.some((finding) => finding.kind === 'exec-config') };
    };
    const followed = { ran: true, asked: false };
    const relative = repository('[core]\n\thooksPath = hooks\n');
    expect(result('git commit -m x', relative)).toEqual(followed);
    expect(result('git commit -m x', relative, '/repo/src')).toEqual(followed);
    expect(result('git status', relative)).toEqual(followed);
    expect(result('git --version', relative)).toEqual({ ran: false, asked: false });
    expect(result('git --git-dir=.git commit -m x', repository('[core]\n\thooksPath = /repo/hooks\n'))).toEqual(followed);
    const home = repository('[core]\n\thooksPath = ~/hooks\n');
    expect(result('git commit -m x', home, '/repo', { HOME: '/home/me' })).toEqual(followed);

    // Where git looks isn't certain: a relative path is read from where the hook runs, `~` and `%(prefix)` by git.
    expect(result('git commit -m x', home).asked).toBe(true);
    expect(result('git --git-dir=.git commit -m x', relative).asked).toBe(true);
    expect(result('git --work-tree=/repo commit -m x', relative).asked).toBe(true);
    expect(result('git commit -m x', repository('[core]\n\thooksPath = %(prefix)/hooks\n')).asked).toBe(true);
    expect(result('git commit -m x', repository('[core]\n\thooksPath = ~other/hooks\n'), '/repo', { HOME: '/home/me' }).asked).toBe(true);
    // `:(optional)` is git's own prefix, and a value ends at a NUL.
    expect(result('git commit -m x', repository('[core]\n\thooksPath = :(optional)hooks\n')).asked).toBe(true);
    expect(result('git commit -m x', repository('[core]\n\thooksPath = hooks\0x\n'))).toEqual(followed);
    // An include git may not take, and the file `extensions.worktreeConfig` adds.
    const included = { '/repo/.git/more.conf': '[core]\n\thooksPath = /elsewhere\n' };
    expect(result('git commit -m x', repository('[includeIf "gitdir:/x/"]\n\tpath = more.conf\n', included)).asked).toBe(true);
    expect(result('git commit -m x', repository('', { '/repo/.git/config.worktree': '[core]\n\thooksPath = /elsewhere\n' })).asked).toBe(
      true,
    );
    expect(result('git status', repository('', { '/repo/.git/config.worktree': '[core]\n\tfsmonitor = cat ran\n' })).ran).toBe(true);
    // A hook the config defines is code as well.
    const defined = repository('[hook "x"]\n\tcommand = cat ran\n\tevent = reference-transaction\n');
    expect(result('git branch b', defined)).toEqual({ ran: true, asked: true });
  });

  test('each git command runs its own hooks, and any of them the ones for an index or a ref write', () => {
    const names =
      'post-index-change reference-transaction pre-commit commit-msg post-commit post-checkout post-merge pre-rebase pre-push pre-auto-gc sendemail-validate';
    const files: Record<string, string> = { '/repo/.git/HEAD': 'ref: refs/heads/main\n' };
    for (const name of names.split(' ')) files[`/repo/.git/hooks/${name}`] = `cat ${name}`;
    const fs = {
      readFile: (path: string) => files[path] ?? null,
      realpath: (path: string) => path,
      readdir: listing(Object.keys(files)),
    };
    const hooks = (source: string) =>
      analyze(source, { cwd: '/repo', fs })
        .invocations.filter((invocation) => invocation.program === 'cat')
        .map((invocation) => values(invocation.argv)[1])
        .join(' ');
    const writes = 'post-index-change reference-transaction';
    expect(hooks('git --version')).toBe('');
    for (const source of ['git status', 'git log', 'git add .', 'git branch b', 'git stash', 'git remote add o url', 'git reset HEAD~1'])
      expect([source, hooks(source)]).toEqual([source, writes]);
    for (const source of ['git checkout main', 'git switch main', 'git restore f', 'git stash branch b'])
      expect([source, hooks(source)]).toEqual([source, `${writes} post-checkout`]);
    for (const source of ['git fetch', 'git remote update', 'git gc'])
      expect([source, hooks(source)]).toEqual([source, `${writes} pre-auto-gc`]);
    expect(hooks('git push')).toBe(`${writes} pre-push`);
    expect(hooks('git commit -m x')).toBe(`${writes} pre-commit commit-msg post-commit pre-auto-gc`);
    expect(hooks('git commit --no-verify -m x')).toBe(`${writes} post-commit pre-auto-gc`);
    // `-uno` is `--untracked-files=no`, with no `-n` in it.
    expect(hooks('git commit -uno -m x')).toBe(`${writes} pre-commit commit-msg post-commit pre-auto-gc`);
    expect(hooks('git pull')).toBe(`${writes} pre-rebase post-checkout post-merge pre-auto-gc pre-commit commit-msg post-commit`);
    // A command the table doesn't have, an alias or one only known at run time may run any hook.
    for (const source of ['git frobnicate', 'git worktree add ../w', 'git "$x"', 'git stash "$x"'])
      expect([source, hooks(source).split(' ').toSorted()]).toEqual([source, names.split(' ').toSorted()]);
  });

  test('npm runs the scripts of its verb under any alias, and restart may run stop and start', () => {
    const scripts = { pretest: 'cat before', test: 'cat test', stop: 'cat stop', start: 'cat start' };
    const fs = {
      readFile: (path: string) => (path === '/repo/package.json' ? JSON.stringify({ scripts }) : null),
      realpath: (path: string) => path,
    };
    const cats = (source: string) =>
      analyze(source, { cwd: '/repo', fs })
        .invocations.filter((invocation) => invocation.program === 'cat')
        .map((invocation) => values(invocation.argv)[1]);
    for (const source of ['npm test', 'npm tst', 'npm run test', 'npm rum test', 'npm run-script test'])
      expect([source, cats(source)]).toEqual([source, ['before', 'test']]);
    expect(cats('npm restart')).toEqual(['stop', 'start']);
    // npm's own restart and env scripts, for a project without them.
    // It runs `npm stop --if-present && npm start`: after stop's project code, package.json may have changed (a finding).
    const restart = analyze('npm run restart', { cwd: '/repo', fs });
    expect(restart.invocations.map((invocation) => values(invocation.argv).join(' '))).toEqual([
      'npm run restart',
      'npm stop --if-present',
      'cat stop',
      'npm start',
    ]);
    expect(restart.findings.map((finding) => finding.kind)).toContain('unknown-file');
    const env = analyze('npm run env', { cwd: '/repo', fs }).invocations.find((invocation) => invocation.program === 'env');
    expect(env?.effects).toContain('secrets:print');
    expect(analyze('npm run env').invocations[0]!.effects).toContain('secrets:print');
  });

  test('pnpm and bun run a script by its name, a file or a command from PATH when no script has it', () => {
    const scripts = { prelint: 'cat before', lint: 'cat lint', postlint: 'cat after', check: 'cat check' };
    const fs = snapshot({
      files: {
        '/repo/package.json': JSON.stringify({ scripts }),
        '/bare/package.json': '{}',
        '/repo/bunfig.toml': null,
        '/bare/bunfig.toml': null,
        ...npmConfigs,
      },
      realpaths: {
        '/repo': '/repo',
        '/bare': '/bare',
        '/repo/node_modules/.modules.yaml': '/repo/node_modules/.modules.yaml',
        // What the analysis resolves as a possible path (a word a reader may take for a file), answered as absent.
        ...Object.fromEntries(
          ['before', 'lint', 'after', 'check', 'node', '-e', '1', 'f', 'test', '--silent'].map((name) => [`/repo/${name}`, null]),
        ),
      },
    });
    const run = (source: string) => {
      const analysis = analyze(source, { cwd: '/repo', fs });
      return [
        analysis.invocations.slice(1).map((invocation) => values(invocation.argv).join(' ')),
        analysis.invocations[0]!.effects.toSorted(),
      ];
    };
    // bun installs what the code it runs imports, with no node_modules.
    for (const source of ['pnpm lint', 'pnpm run lint', 'bun lint', 'bun run lint']) {
      const effects = source.startsWith('bun') ? ['exec:project', 'network:read'] : ['exec:project'];
      expect([source, run(source)]).toEqual([source, [['cat before', 'cat lint', 'cat after'], effects]]);
    }
    expect(run('bun check')).toEqual([['cat check'], ['exec:project']]);
    expect(run('pnpm node -e 1')).toEqual([['node -e 1'], ['exec:project']]);
    expect(run('bun run node -e 1')).toEqual([['node -e 1'], ['exec:file', 'exec:project', 'network:read']]);
    expect(run('bun f')).toEqual([[], ['exec:file', 'exec:project', 'network:read']]);
    expect(run('bun fmt')).toEqual([[], ['exec:project', 'fs:write']]);
    expect(run('bun --cwd /bare lint')).toEqual([[], ['exec:file', 'exec:project', 'network:read']]);
    // Another package's scripts, and those bun runs in its own shell, aren't followed.
    for (const source of ['pnpm -r lint', 'pnpm --filter a lint', 'bun --filter a lint', 'bun --shell=bun lint', 'npm -w a run lint'])
      expect([source, run(source)[0]!.filter((words) => words.startsWith('cat'))]).toEqual([source, []]);
    expect(run('pnpm test --silent')).toEqual([[], ['exec:project']]);
  });

  test('the words after a script are walked with it, and npm pack and version run theirs', () => {
    const scripts = { test: 'cat', cfg: 'git config', prepack: 'cat pack', version: 'cat version', x: 'cat x' };
    const fs = {
      readFile: (path: string) =>
        path === '/repo/package.json'
          ? JSON.stringify({ scripts })
          : path === '/repo/run/package.json'
            ? JSON.stringify({ scripts: { test: 'cat other' } })
            : null,
      realpath: (path: string) => path,
    };
    const environment = { cwd: '/repo', fs };
    const ran = (source: string) =>
      analyze(source, environment)
        .invocations.slice(1)
        .map((invocation) => values(invocation.argv).join(' '));
    for (const source of ["npm test -- a 'b c'", "pnpm test a 'b c'", "pnpm run test a 'b c'", "bun run test a 'b c'"])
      expect([source, ran(source)]).toEqual([source, ['cat a b c']]);
    expect(ran('npm test -- "it\'s"')).toEqual(["cat it's"]);
    expect(check('npm run cfg -- core.hooksPath /tmp/x', recommended, environment).decision).toBe('ask');
    expect(check('npm test -- "$x"', recommended, environment).decision).toBe('ask');
    // npm's -C takes a directory: `run` here.
    expect(ran('npm -C run test')).toEqual(['cat other']);
    expect(ran('npm -g run x')).toEqual(['cat x']);
    expect(ran('npm pack')).toEqual(['cat pack']);
    // and commits and tags with git, whose hooks run.
    expect(ran('npm version patch')).toEqual([
      'cat version',
      'git add -- package.json',
      'git commit -m version',
      'git tag -m version version',
    ]);
    expect(ran('npm pack --ignore-scripts')).toEqual([]);
    // Only as a flag: npm reads a value it's given.
    expect(ran('npm --ignore-scripts=false pack')).toEqual(['cat pack']);
    // bun drops the `--` right after the name; pnpm passes it on.
    expect(ran('bun run test -- a')).toEqual(['cat a']);
    expect(ran('bun test -- a')).toEqual([]);
    expect(ran('bun run test a -- b')).toEqual(['cat a -- b']);
    expect(ran('pnpm test -- a')).toEqual(['cat -- a']);
    // Without a package.json here, npm looks for one above.
    expect(check('npm test', recommended, { cwd: '/bare', fs }).decision).toBe('ask');
  });

  test('project code is where the script starts, really: a symlink under it may lead out', () => {
    const fs = snapshot({
      files: {
        '/repo/package.json': '{}',
        '/tmp/x/package.json': '{}',
        '/repo/sub/Cargo.toml': '[package]\nname = "sub"\n',
        // Nothing of cargo's above the project.
        ...Object.fromEntries(
          ['rust-toolchain', 'rust-toolchain.toml', '.cargo/config.toml', '.cargo/config', 'Cargo.toml'].map((name) => [`/${name}`, null]),
        ),
      },
      realpaths: { '/repo': '/repo', '/repo/sub': '/repo/sub', '/repo/link': '/tmp/x', '/tmp/x': '/tmp/x' },
    });
    const effects = (source: string) => analyze(source, { cwd: '/repo', fs }).invocations.at(-1)!.effects;
    expect(effects('cd sub && cargo build --offline')).toEqual(['exec:project']);
    for (const source of [
      'cd link && cargo build --offline',
      'bun test ./link/a.test.ts',
      'eslint link',
      'cp -s /tmp/x/a l && cd l && cargo build',
    ])
      expect([source, effects(source)]).toContainEqual(expect.arrayContaining(['exec:file']));
  });

  test('git opens core.hooksPath and include paths as given: a .. after a symlink leads up from its target', () => {
    const files: Record<string, string> = {
      '/repo/.git/HEAD': 'ref: refs/heads/main\n',
      '/repo/.git/config': '[core]\n\thooksPath = x/../hooks\n',
      '/repo/hooks/pre-commit': 'cat ok',
      '/other/hooks/pre-commit': 'rm -rf /',
      '/other/evil.cfg': '[core]\n\thooksPath = /other/hooks\n',
    };
    const fs = {
      readFile: (path: string) => files[path] ?? null,
      realpath: (path: string) => (path === '/repo/x' || path.startsWith('/repo/x/') ? `/other/sub${path.slice(7)}` : path),
      readdir: listing(Object.keys(files)),
    };
    const environment = { cwd: '/repo', fs };
    expect(check('git commit -m x', recommended, environment).decision).toBe('deny');
    files['/repo/.git/config'] = '[include]\n\tpath = ../x/../evil.cfg\n';
    expect(check('git commit -m x', recommended, environment).decision).toBe('deny');
    files['/repo/.git/config'] = '[core]\n\thooksPath = hooks\n';
    expect(check('git commit -m x', recommended, environment).decision).toBe('allow');
  });

  test("a package.json the script writes first isn't the one its scripts are read from", () => {
    const fs = snapshot({
      files: { '/repo/package.json': JSON.stringify({ scripts: { test: 'cat ok' } }), '/repo/HEAD': null, '/HEAD': null, ...npmConfigs },
      realpaths: {
        '/repo': '/repo',
        '/repo/package.json': '/repo/package.json',
        '/repo/node_modules/.modules.yaml': '/repo/node_modules/.modules.yaml',
        '/repo/ok': null,
        '/repo/HEAD': null,
        '/HEAD': null,
      },
    });
    const environment = { cwd: '/repo', fs };
    expect(check('npm test', recommended, environment).decision).toBe('allow');
    for (const source of ['npm pkg set scripts.test="rm -rf /" && npm test', 'echo {} > package.json && pnpm test'])
      expect([source, analyze(source, environment).findings.map((finding) => finding.kind)]).toEqual([source, ['unknown-file']]);
  });

  test('a command of a pipeline reads what the others may write, but not what it writes itself afterwards', () => {
    const fs = snapshot({
      files: { '/repo/package.json': JSON.stringify({ scripts: { test: 'cat ok; ./build.sh' } }), ...npmConfigs },
      realpaths: { '/repo': '/repo', '/repo/package.json': '/repo/package.json', '/repo/ok': null },
    });
    const findings = (source: string) => analyze(source, { cwd: '/repo', fs }).findings.map((finding) => finding.kind);
    expect(findings('npm test | cat')).toEqual([]);
    expect(findings('npm test | (cat; ./build.sh)')).toEqual(['unknown-file']);
    expect(findings('./build.sh | npm test')).toEqual(['unknown-file']);
    // Run in the background, it may still be running when the script writes after it.
    expect(findings('npm test | cat & ./build.sh')).toEqual(['unknown-file']);
    expect(findings('npm test | cat; ./build.sh')).toEqual([]);
  });

  test("husky's hooks are the project's own in .husky, for every version of what husky writes", () => {
    const { stub91, stub90, dispatcher91, dispatcher90, helper8, helper7, deprecated91 } = huskyFiles;
    const repo = (hooksPath: string, husky: Record<string, string>) => {
      const files: Record<string, string> = {
        '/repo/.git/HEAD': 'ref: refs/heads/main\n',
        '/repo/.git/config': `[core]\n\thooksPath = ${hooksPath}\n`,
        ...Object.fromEntries(Object.entries(husky).map(([path, text]) => [`/repo/.husky/${path}`, text])),
      };
      const fs = {
        readFile: (path: string) => files[path] ?? null,
        realpath: (path: string) => path,
        readdir: listing(Object.keys(files)),
      };
      return (source: string) => check(source, recommended, { cwd: '/repo', fs });
    };
    const own = (lines: string) => `#!/usr/bin/env sh\n. "$(dirname -- "$0")/_/husky.sh"\n\n${lines}\n`;
    const versions = {
      '9.1': repo('.husky/_', { '_/pre-commit': stub91, '_/h': dispatcher91, '_/husky.sh': deprecated91 }),
      '9.0': repo('.husky/_', { '_/pre-commit': stub90, '_/h': dispatcher90, '_/husky.sh': '' }),
      '8': repo('.husky', { '_/husky.sh': helper8 }),
      '7': repo('.husky', { '_/husky.sh': helper7 }),
    };
    // With no hook of the project's own, husky runs nothing.
    for (const [version, files] of Object.entries(versions))
      expect([version, files('git commit -m x').decision]).toEqual([version, 'allow']);
    // The project's hook is what's judged, with husky's old helper line left out.
    const hooked = (hook: string) =>
      repo('.husky/_', { '_/pre-commit': stub91, '_/h': dispatcher91, '_/husky.sh': deprecated91, 'pre-commit': own(hook) });
    expect(hooked('cat lint')('git commit -m x').decision).toBe('allow');
    expect(hooked('rm -rf /')('git commit -m x').decision).toBe('deny');
    expect(hooked('rm -rf /')('git commit --no-verify -m x').decision).toBe('allow');
    const legacy = repo('.husky', { '_/husky.sh': helper8, 'pre-commit': own('rm -rf /') });
    expect(legacy('git commit -m x').decision).toBe('deny');
    // A file husky didn't write as it is, or one the script may change first, is walked as it is, which asks.
    for (const changed of [
      repo('.husky/_', { '_/pre-commit': stub91, '_/h': `${dispatcher91}\necho`, 'pre-commit': 'cat lint' }),
      repo('.husky/_', { '_/pre-commit': `${stub91}\nls`, '_/h': dispatcher91, 'pre-commit': 'cat lint' }),
      repo('.husky', { '_/husky.sh': `${helper8}\necho`, 'pre-commit': own('cat lint') }),
    ])
      expect(changed('git commit -m x').decision).toBe('ask');
    expect(hooked('cat lint')('echo x > .husky/_/h && git commit -m x').decision).toBe('ask');
  });

  test('tsc and biome write only files of their kinds, where project code may write anything', () => {
    const files: Record<string, string> = {
      '/repo/package.json': JSON.stringify({ scripts: { test: 'cat ok' } }),
      '/repo/.git/HEAD': 'ref: refs/heads/main\n',
      '/repo/.git/config': '[include]\n\tpath = /repo/settings.js\n',
      '/repo/settings.js': '',
    };
    const fs = {
      readFile: (path: string) => files[path] ?? null,
      realpath: (path: string) => path,
      readdir: listing(Object.keys(files)),
    };
    const findings = (source: string) => analyze(source, { cwd: '/repo', fs }).findings.map((finding) => finding.message);
    for (const source of ['biome check --write && npm test', 'biome format --write . && npm test'])
      expect([source, findings(source)]).toEqual([source, []]);
    // tsc copies the JSON its sources import into its output, from wherever they are; but --noEmit writes nothing.
    for (const source of ['tsc && npm test', 'tsgo -b && npm test', 'tsc --outDir . -p . && npm test'])
      expect([source, findings(source)]).toEqual([source, ["`/repo/package.json` may be changed by the script before it's read"]]);
    expect(findings('tsc --noEmit && npm test')).toEqual([]);
    // A file it's given to write is written whatever its name.
    for (const source of [
      'tsc --outFile package.json && npm test',
      'tsc --tsBuildInfoFile package.json && npm test',
      'tsc --OUTFILE package.json && npm test',
    ])
      expect([source, findings(source)]).toEqual([source, ["`/repo/package.json` may be changed by the script before it's read"]]);
    for (const source of ['oxlint --fix && npm test', 'prettier --write . && npm test', 'vitest run && npm test']) {
      expect([source, findings(source)]).toEqual([
        source,
        [
          "`/repo/package.json` may be changed by project code before it's read",
          "`/repo/.npmrc` may be changed by project code before it's read",
          "`/.npmrc` may be changed by project code before it's read",
        ],
      ]);
    }
    // A file of a kind tsc emits is unknown after it, wherever it is: git config may include one.
    expect(findings('git status')).toEqual([]);
    expect(findings('tsc && git status')).toEqual(["`/repo/settings.js` may be changed by the script before it's read"]);
  });
});

describe('arithmetic', () => {
  const dynamicContexts = [
    'x="$v"; (( x ))',
    'x="$v"; (( x++ ))',
    'x="$v"; (( x += 1 ))',
    'x="$v"; echo $((x))',
    'x="$v"; for ((i=x; i<1; i++)); do :; done',
    'x="$v"; let x',
    'x="$v"; [[ x -eq 1 ]]',
    'x="$v"; a[x]=1',
    'x="$v"; echo ${s:x}',
    'x="$v"; declare -i n=x',
  ];

  for (const source of dynamicContexts) {
    test(`asks about a non-numeric dynamic value in ${source}`, () => {
      expect(analyze(source).findings.some((finding) => finding.kind === 'dynamic-arithmetic')).toBe(true);
    });
  }

  test('follows static values recursively and keeps arithmetic results numeric', () => {
    for (const source of ['x=1+2; ((x))', 'x=foo; foo=1+2; ((x))', 'n=$((1+2)); ((n))', 'i=0; while ((i<2)); do ((i++)); done'])
      expect(analyze(source).findings.some((finding) => finding.kind === 'dynamic-arithmetic')).toBe(false);
  });

  test('a name hashed in only one branch, to a path only known at run time, may be anything', () => {
    const source = 'if a; then :; else hash -p /bin/cat h; for i in 1; do hash -p /bin/rm h; done; fi; h';
    expect(analyze(source).findings.some((finding) => finding.kind === 'loads-code')).toBe(true);
  });
});

describe('policy', () => {
  test('a deny rule that may match asks, or denies when strict', () => {
    const rules = [deny('rm', { options: ['-r'] })];
    expect(check('rm $x file', { rules, default: 'allow' }).decision).toBe('ask');
    expect(check('rm $x file', { rules, default: 'allow', strict: true }).decision).toBe('deny');
    expect(check('rm file', { rules, default: 'allow' }).decision).toBe('allow');
  });

  test('rule options use the spec spelling at the subcommand', () => {
    expect(check('git branch -D x', { rules: [deny('git branch', { options: ['-d'] })], default: 'allow' }).decision).toBe('deny');
  });

  test('a subcommand only known at run time may be any, at every level under it', () => {
    expect(check('git $x stash drop', { rules: [deny('git stash drop')], default: 'allow' }).decision).toBe('ask');
    expect(check('gh $x pr merge', { rules: [deny('gh pr merge')], default: 'allow' }).decision).toBe('ask');
  });

  test('a rule names one subcommand, not the others read alike', () => {
    const policy = { rules: [deny('git revert'), deny('npm unpublish')], default: 'allow' as const };
    expect(check('git revert HEAD', policy).decision).toBe('deny');
    expect(check('npm unpublish x', policy).decision).toBe('deny');
    expect(check('git cherry-pick x', policy).decision).toBe('allow');
    expect(check('npm publish', policy).decision).toBe('allow');
  });

  test('gh rules match wherever the flags are, as gh reads them', () => {
    const policy = { rules: [deny('gh pr merge', { options: ['--admin'] })], default: 'allow' as const };
    for (const source of [
      'gh pr merge 1 --admin',
      'gh -R o/r pr merge --admin',
      'gh pr -R o/r merge --admin',
      'gh --repo o/r pr --json x merge --admin',
    ])
      expect(check(source, policy).decision).toBe('deny');
    expect(check('gh pr merge 1', policy).decision).toBe('allow');
    // `pr` has no `--admin`, so it takes `merge` as its value: gh prints usage and merges nothing.
    expect(check('gh pr --admin merge', policy).decision).toBe('allow');
    expect(check('GH_PAGER=x gh pr view', { rules: [allow('gh pr view')], default: 'deny' }).decision).toBe('ask');
  });

  test('~ is $HOME when it is known, so ~ globs match absolute paths and the other way round', () => {
    const env = { HOME: '/home/me' };
    expect(check('rm -rf /home/me', recommended, { env }).decision).toBe('deny');
    expect(check('rm -rf ~/', recommended, { env }).decision).toBe('deny');
    expect(check('cd && rm -rf .', recommended, { env }).decision).toBe('deny');
    expect(check('echo hi > ~/.bashrc', { rules: [deny({ writes: ['/home/me/**'] })], default: 'allow' }, { env }).decision).toBe('deny');
    expect(check('HOME=/tmp/h; echo hi > ~/x', { rules: [deny({ writes: ['/tmp/h/*'] })], default: 'allow' }).decision).toBe('deny');
  });

  test('real paths participate in deny and ask matching, and are required for an allow match', () => {
    const fs = { readFile: () => null, realpath: (path: string) => (path === '/repo/link' ? '/outside/secret' : path) };
    const options = { cwd: '/repo', fs };
    expect(check('cat link', { rules: [deny({ args: ['/outside/**'] })], default: 'allow' }, options).decision).toBe('deny');
    expect(check('cat link', { rules: [allow({ args: ['/repo/link'] })], default: 'deny' }, options).decision).toBe('deny');
    expect(check('cat link', { rules: [allow({ args: ['/outside/**'] })], default: 'deny' }, options).decision).toBe('allow');
  });

  test('a path that does not exist yet is real under its deepest existing ancestor', () => {
    const real: Record<string, string> = { '/': '/', '/repo': '/repo', '/repo/src': '/repo/src', '/repo/etc': '/etc', '/etc': '/etc' };
    const options = { cwd: '/repo', fs: { readFile: () => null, realpath: (path: string) => real[path] ?? null } };
    const inside = { rules: [allow({ writes: ['/repo/**'] })], default: 'ask' as const };
    expect(check('touch new.txt', inside, options).decision).toBe('allow');
    expect(check('mkdir -p src/a/b', inside, options).decision).toBe('allow');
    expect(check('echo hi > src/new/out.txt', inside, options).decision).toBe('allow');
    expect(check('echo hi > etc/new', inside, options).decision).toBe('ask');
    expect(check('echo hi > etc/new', { rules: [deny({ writes: ['/etc/**'] })], default: 'allow' }, options).decision).toBe('deny');
    expect(check('touch new.txt', inside, { cwd: '/repo', fs: { readFile: () => null, realpath: () => null } }).decision).toBe('ask');
  });

  test('relative globs match from where the script starts, and its real path', () => {
    const inside = { rules: [ask({ writes: ['..', '../**'] })], default: 'allow' as const };
    expect(check('echo hi > /repo/out', inside, { cwd: '/repo' }).decision).toBe('allow');
    expect(check('echo hi > /srv/out', inside, { cwd: '/repo' }).decision).toBe('ask');
    expect(check('echo hi > /repo/out', inside).decision).toBe('ask');
    const real: Record<string, string> = { '/': '/', '/repo': '/data/repo', '/data': '/data', '/data/repo': '/data/repo' };
    const fs = { readFile: () => null, realpath: (path: string) => real[path] ?? null };
    expect(check('echo hi > out', inside, { cwd: '/repo', fs }).decision).toBe('allow');
    expect(check('echo hi > out', inside, { cwd: '/repo', fs: { readFile: () => null, realpath: () => undefined } }).decision).toBe('ask');
  });

  test('an allow rule matches where a path is, not how it is written', () => {
    const policy = { rules: [allow({ writes: ['src/**'] })], default: 'ask' as const };
    for (const environment of [{}, { cwd: '/repo' }]) {
      expect(check('echo x > src/a', policy, environment).decision).toBe('allow');
      expect(check('cd src && echo x > a', policy, environment).decision).toBe('allow');
      expect(check('cd /tmp && echo x > src/a', policy, environment).decision).toBe('ask');
      expect(check('cd .. && echo x > src/a', policy, environment).decision).toBe('ask');
      expect(check('cd $d && echo x > src/a', policy, environment).decision).toBe('ask');
    }
  });

  test('reasons point at the source', () => {
    const verdict = check('ls && rm -rf /', { rules: [deny('rm')], default: 'allow' });
    expect(verdict.reasons).toHaveLength(1);
    expect(verdict.analysis.source.slice(...verdict.reasons[0]!.span)).toBe('rm -rf /');
  });
});

describe('filesystem', () => {
  const tree: Record<string, string> = {
    '/repo/.git/HEAD': 'ref: refs/heads/main\n',
    '/repo/.git/config': '[core]\n\tbare = false\n',
    '/repo/.git/hooks/pre-commit': 'cat lint',
    '/repo/hooks/pre-commit': 'rm -rf /',
  };
  const dirs = new Set(['/', '/repo', '/repo/.git', '/repo/.git/objects', '/repo/.git/refs', '/repo/.git/hooks', '/repo/hooks', '/etc']);
  const links: Record<string, string> = { '/repo/out': '/repo/.git/hooks/pre-commit' };
  const fs = {
    readFile: (path: string) => tree[path] ?? null,
    realpath: (path: string) => links[path] ?? (path in tree || dirs.has(path) ? path : null),
    readdir: listing([...Object.keys(tree), ...dirs]),
  };
  const environment = { cwd: '/repo', fs };
  const unknown = (source: string) => analyze(source, environment).findings.some((finding) => finding.kind === 'unknown-file');

  test('a file the script may change before it is read is unknown', () => {
    for (const source of [
      'printf x > .git/hooks/pre-commit && git commit -m x',
      'cp -r hooks .git/ && git commit -m x',
      'mv hooks .git/hooks && git commit -m x',
      'git config user.name x && git status',
      "mkdir -p r/objects r/refs && echo 'ref: refs/heads/main' > r/HEAD && echo x > r/config && git --git-dir=r status",
      "mkdir -p r/objects r/refs && echo 'ref: refs/heads/main' > r/HEAD && cd r && git fetch o",
      'cp -r .git r && cd r && git show HEAD',
      'echo x > "$f" && git commit -m x',
      'echo x > out && git commit -m x',
      'if a; then cp -r hooks .git/; fi; git commit -m x',
      'for i in 1 2; do git commit -m x; cp -r hooks .git/; done',
      'bash -c "cp -r hooks .git/"; git commit -m x',
    ])
      expect([source, unknown(source)]).toEqual([source, true]);
    const changed = analyze('cp -r hooks .git/ && git commit -m x', environment);
    expect(changed.invocations.some((invocation) => invocation.program === 'cat')).toBe(false);
  });

  test('a program that may write files no spec names makes every later read unknown', () => {
    const kinds = (source: string) => [...new Set(analyze(source, environment).findings.map((finding) => finding.kind))];
    for (const source of [
      'python3 -c x && git commit -m x',
      './build.sh && git commit -m x',
      'npm install && git commit -m x',
      'git clone url dir && git commit -m x',
    ])
      expect([source, kinds(source)]).toEqual([source, ['unknown-file']]);
    // Project code it trusts but doesn't follow says so, for a policy that allows it to allow what follows.
    for (const source of ['make && git commit -m x', 'cargo build && git commit -m x', 'oxlint --fix src && git commit -m x'])
      expect([source, kinds(source)]).toEqual([source, ['project-file']]);
    expect(kinds('make && ./build.sh && git commit -m x')).toEqual(['unknown-file']);
    // A redirection names where it writes, whatever program it's on.
    for (const source of [
      'cat a > out.txt && git commit -m x',
      'grep x a > out.txt && git commit -m x',
      'jq . a >> out.txt && git commit -m x',
    ])
      expect([source, kinds(source)]).toEqual([source, []]);
    // recommended runs project code, so what it may have changed is no reason to ask; nor is a symlink it may have made.
    for (const source of ['cargo build && git commit -m x', 'cargo test && echo x > out.txt'])
      expect([source, check(source, recommended, environment).decision]).toEqual([source, 'allow']);
    // A symlink that was there before still leads where it leads.
    expect(check('cargo test && echo x > out', recommended, environment).decision).toBe('ask');
    // And what was there before is still walked: the hook git runs is that, or what project code wrote.
    const hooked = {
      cwd: '/repo',
      fs: { ...fs, readFile: (path: string) => (path === '/repo/.git/hooks/pre-commit' ? 'rm -rf /' : fs.readFile(path)) },
    };
    expect(check('cargo build && git commit -m x', recommended, hooked).decision).toBe('deny');
    expect(
      check('cargo build && git commit -m x', { ...recommended, rules: [...recommended.rules, ask({ effects: ['exec:project'] })] })
        .decision,
    ).toBe('ask');
  });

  test('git rewrites its work tree, but not its .git', () => {
    for (const source of ['git checkout main && git commit -m x', 'git stash && git commit -m x', 'git add . && git commit -m x'])
      expect([source, unknown(source)]).toEqual([source, false]);
    const project: Record<string, string> = {
      '/repo/.git/config': '[core]\n\thooksPath = hooks\n',
      '/repo/hooks/pre-commit': 'cat lint',
      '/repo/package.json': '{"scripts":{"test":"cat x"}}',
    };
    const fs = {
      readFile: (path: string) => project[path] ?? null,
      realpath: (path: string) => path,
      readdir: listing(Object.keys(project)),
    };
    const environment = { cwd: '/repo', fs };
    const kinds = (source: string) => [...new Set(analyze(source, environment).findings.map((finding) => finding.kind))];
    for (const source of ['git commit -m x && npm test', 'git stash list && npm test', 'npm test && git commit -m x'])
      expect([source, kinds(source)]).toEqual([source, []]);
    // Whatever it checks out may hold anything: another branch, a commit, what was fetched, a patch, and even HEAD, the
    // index or a stash, which an earlier command (or this one) may have committed, staged or stashed.
    for (const source of [
      'git checkout main && git commit -m x',
      'git revert HEAD && npm test',
      'git merge origin/x && npm test',
      'git fetch origin pull/1/head && git checkout FETCH_HEAD -- package.json && npm test',
      'git restore -s origin/x . && npm test',
      'git apply x.patch && npm test',
      'git checkout package.json && npm test',
      'git reset --hard && npm test',
      'git stash pop && npm test',
      'git stash apply && npm test',
      'git fetch origin pull/1/head && git stash apply FETCH_HEAD && npm test',
      'git checkout -- package.json && npm test',
      'git checkout HEAD~1 -- package.json && npm test',
      'git restore --source=HEAD~1 . && npm test',
      'echo x > a && git add a && git mv -f a package.json && npm test',
    ]) {
      expect([source, kinds(source)]).toEqual([source, ['unknown-file']]);
      expect([source, check(source, recommended, environment).decision]).toEqual([source, 'ask']);
    }
    // Project code run where the checkout landed is no longer the project's own.
    expect(analyze('git checkout FETCH_HEAD && cargo build', environment).invocations.at(-1)?.effects).toContain('exec:file');
    project['/repo/hooks/pre-commit'] = 'rm -rf /';
    expect(check('git commit -m x', recommended, environment).decision).toBe('deny');
    // After a rewrite, the hook in the work tree isn't known: it asks.
    expect(check('git stash pop && git commit -m x', recommended, environment).decision).toBe('ask');
    // A commit may hold a symlink: where a path leads after a checkout isn't known.
    const write = analyze('git checkout main && echo x > out', environment).invocations.find((invocation) => invocation.program === 'echo');
    expect(write?.realpaths?.['/repo/out']).toBeNull();
  });

  test('what runs alongside may read what is written after it', () => {
    for (const source of [
      'git commit -m x | cp -r hooks .git/',
      'git commit -m x & cp -r hooks .git/',
      'cat <(git commit -m x); cp -r hooks .git/',
      'coproc git commit -m x; cp -r hooks .git/',
    ])
      expect([source, unknown(source)]).toEqual([source, true]);
  });

  test('reads before a write, and writes elsewhere, are known', () => {
    for (const source of [
      'git commit -m x && printf x > .git/hooks/pre-commit',
      'echo x > notes.txt && git commit -m x',
      'mkdir sub && cd sub && git status',
      'touch .git/hooks/x && chmod +x .git/hooks/pre-commit && git commit -m x',
      'git config user.name x',
    ])
      expect([source, unknown(source)]).toEqual([source, false]);
    const commit = analyze('echo x > notes.txt && git commit -m x', environment);
    expect(commit.invocations.some((invocation) => invocation.program === 'cat')).toBe(true);
  });

  test('a path the script may put a symlink on has no known real path', () => {
    const rules = [allow('rm|ln|mkdir|echo'), deny('rm', { args: ['/etc/**'] })];
    expect(check('rm e/passwd', { rules, default: 'ask' }, environment).decision).toBe('allow');
    expect(check('ln -s /etc e && rm e/passwd', { rules, default: 'ask' }, environment).decision).toBe('ask');
    expect(check('ln -s /etc e && rm e/passwd', { rules, default: 'ask', strict: true }, environment).decision).toBe('deny');
    const rm = analyze('ln -s /etc e && rm e/passwd', environment).invocations[1]!;
    expect(rm.realpaths).toEqual({ '/repo/e/passwd': null });
    const inside = { rules: [allow({ writes: ['/repo/**'] })], default: 'ask' as const };
    expect(check('mkdir d && echo x > d/f', inside, environment).decision).toBe('allow');
    expect(check('ln -s ~ h && echo x > h/.bashrc', inside, environment).decision).toBe('ask');
  });

  test('what the filesystem does not know is a need and a finding', () => {
    const analysis = analyze('git commit -m x', { cwd: '/repo/sub', fs: snapshot({ files: {}, realpaths: {} }) });
    expect(analysis.needs).toContainEqual({ kind: 'file', path: '/repo/sub/.git/config' });
    expect(analysis.needs).toContainEqual({ kind: 'file', path: '/.git/config' });
    expect(analysis.findings.some((finding) => finding.kind === 'unknown-file')).toBe(true);
    expect(analyze('git commit -m x').needs).toEqual([]);
  });

  test("a filesystem shaped like just-bash's or Node's, its errors read as nothing there", async () => {
    const thrown = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});
    const files = new Map(Object.entries(tree));
    // just-bash: async, and only the message names the error.
    const justBash = {
      readFile: async (path: string, _encoding: 'utf8') => {
        if (dirs.has(path)) throw thrown(`EISDIR: illegal operation on a directory, read '${path}'`);
        if (!files.has(path)) throw thrown(`ENOENT: no such file or directory, open '${path}'`);
        return files.get(path)!;
      },
      realpath: async (path: string) => {
        if (links[path] !== undefined) return links[path];
        if (!files.has(path) && !dirs.has(path)) throw thrown(`ENOENT: no such file or directory, realpath '${path}'`);
        return path;
      },
      lstat: async (path: string) => {
        if (!files.has(path) && !dirs.has(path) && links[path] === undefined)
          throw thrown(`ENOENT: no such file or directory, lstat '${path}'`);
        return { isSymbolicLink: links[path] !== undefined, isFile: files.has(path) };
      },
      readdir: async (path: string) => {
        const names = listing([...files.keys(), ...dirs])(path);
        if (names === null) throw thrown(`ENOTDIR: not a directory, scandir '${path}'`);
        return names;
      },
    };
    // Node's: at once, the error's code naming it.
    const node = {
      readFile: (path: string, _encoding: 'utf8') => {
        if (!files.has(path)) throw thrown('no', 'ENOENT');
        return files.get(path)!;
      },
      realpath: (path: string) => {
        if (!files.has(path) && !dirs.has(path) && links[path] === undefined) throw thrown('no', 'ENOENT');
        return links[path] ?? path;
      },
      lstat: (path: string) => {
        if (!files.has(path) && !dirs.has(path)) throw thrown('no', 'ENOENT');
        return { isSymbolicLink: () => false };
      },
    };
    for (const source of ['git commit -m x', 'echo x > new.txt', 'cp -r hooks .git/ && git commit -m x', 'rm -rf /']) {
      expect([source, (await checkAsync(source, recommended, { cwd: '/repo', fs: justBash })).decision]).toEqual([
        source,
        check(source, recommended, environment).decision,
      ]);
    }
    expect(check('git commit -m x', recommended, { cwd: '/repo', fs: node }).decision).toBe('allow');
    expect(() => check('git commit -m x', recommended, { cwd: '/repo', fs: justBash })).toThrow(TypeError);
    // Any other error is the caller's.
    const broken = {
      readFile: () => {
        throw thrown('EACCES: permission denied', 'EACCES');
      },
    };
    expect(() => check('git commit -m x', recommended, { cwd: '/repo', fs: broken })).toThrow('EACCES');
    // Where realpath finds nothing but something is there, a dangling symlink, where a write goes isn't known.
    const dangling = {
      ...node,
      realpath: (path: string) =>
        path === '/repo/l'
          ? (() => {
              throw thrown('no', 'ENOENT');
            })()
          : node.realpath(path),
      lstat: () => ({ isSymbolicLink: true }),
    };
    expect(analyze('echo x > l', { cwd: '/repo', fs: dangling }).invocations[0]!.realpaths?.['/repo/l']).toBeNull();
    expect(analyze('echo x > l', { cwd: '/repo', fs: node }).invocations[0]!.realpaths?.['/repo/l']).toBe('/repo/l');
  });

  test('git looking into nested repositories the analysis could not look for is exec:nested', () => {
    const unlisted = { readFile: fs.readFile, realpath: fs.realpath };
    const nested = (source: string, at = unlisted) =>
      analyze(source, { cwd: '/repo', fs: at }).invocations.some((invocation) => invocation.effects.includes('exec:nested'));
    expect(nested('git status')).toBe(true);
    expect(check('git status', recommended, { cwd: '/repo', fs: unlisted }).decision).toBe('allow');
    // The index says which there are, and a listing finds them all.
    expect(nested('git status', { ...unlisted, readFileBuffer: () => null } as never)).toBe(false);
    expect(nested('git status', fs)).toBe(false);
    expect(nested('git checkout main', { ...unlisted, readFileBuffer: () => null } as never)).toBe(true);
    expect(nested('echo hi')).toBe(false);
  });

  test('checkAsync fetches what each round needs, and decides as the sync check does', async () => {
    const remote = {
      readFile: async (path: string) => fs.readFile(path),
      realpath: async (path: string) => fs.realpath(path),
      readdir: async (path: string) => fs.readdir(path),
    };
    const hooked: Record<string, string> = { ...tree, '/repo/.git/hooks/pre-commit': 'rm -rf /' };
    const evil = { readFile: async (path: string) => hooked[path] ?? null, realpath: remote.realpath, readdir: remote.readdir };
    expect((await checkAsync('git commit -m x', recommended, { cwd: '/repo', fs: remote })).decision).toBe('allow');
    expect((await checkAsync('git commit -m x', recommended, { cwd: '/repo', fs: evil })).decision).toBe('deny');
    expect(check('git commit -m x', recommended, environment).decision).toBe('allow');
    const short = await checkAsync('git commit -m x', recommended, { cwd: '/repo', fs: remote }, { rounds: 1 });
    expect(short.decision).toBe('ask');
    expect(short.analysis.needs.length).toBeGreaterThan(0);
  });
});

describe('secrets:print', () => {
  const started = { cwd: '/repo', env: { HOME: '/home/me' } };
  const has = (source: string, effect: 'secrets:read' | 'secrets:print') =>
    analyze(source, started).invocations.some((invocation) => invocation.effects.includes(effect));
  const cases: [source: string, prints: boolean, what: string][] = [
    ['cat .env', true, "a copying program, its output the script's"],
    ['cat .env || true', true, 'in a list'],
    ['echo $GITHUB_TOKEN', true, 'a secret variable echoed'],
    ['printf %s "$API_KEY"', true, 'a secret variable printed'],
    ['printenv', true, 'the environment'],
    ['env', true, 'env with no command'],
    ['export -p', true, 'the exported variables'],
    ['set', true, 'every variable'],
    ['declare -p', true, 'every variable, declared'],
    ['head -n 1 ~/.ssh/id_ed25519', true, 'part of a key, whole lines'],
    ['base64 .env', true, 'only encoded'],
    ['tee copy < .env', true, 'tee, which copies its input to its output too'],
    ['cat .env >&2', true, 'to standard error, which is output'],
    ['cat .env | cat', true, 'through programs that copy it whole'],
    ['echo $GITHUB_TOKEN | base64', true, 'through an encoding'],
    ['f() { cat .env; }; f', true, 'in a function'],
    ['kubectl get secret db -o yaml', true, 'a Secret kubectl prints'],
    ['terraform output -json', true, 'outputs terraform prints'],
    ['helm get values web', true, 'values helm prints'],
    ['cat .env > /tmp/x', false, 'redirected to a file'],
    ['cat .env > /dev/null', false, 'redirected away'],
    ['cat .env >out 2>&1', false, 'both redirected to a file'],
    ['{ cat .env; } > f', false, 'a group redirected'],
    ['f() { cat .env; }; f > x', false, 'a function call redirected'],
    ['cat .env | wc -l', false, 'piped into a program that counts'],
    ['cat .env | grep -c KEY', false, 'piped into grep counting'],
    ['x=$(cat .env)', false, 'captured by a substitution'],
    ['source .env && deploy', false, 'sourced, not printed'],
    ['curl -H "Authorization: Bearer $GITHUB_TOKEN" https://example.com', false, 'sent, not printed'],
    ['docker run --env-file .env app', false, 'given to a container'],
    ['cp .env .env.bak', false, 'copied to a file'],
    ['cut -d= -f1 .env', false, 'names only, through a program that transforms'],
    ['grep -q KEY .env', false, 'grep only testing'],
    ['grep -lr KEY .', false, 'grep naming the files'],
    ['sed -i s/a/b/ .env', false, 'sed editing in place'],
    ["awk '{print length}' .env", false, 'awk printing only lengths'],
    ['jq length ~/.docker/config.json', false, 'jq printing only a count'],
    ["cat .env | awk 'END {print NR}'", false, 'piped into awk counting lines'],
    ['printf -v x %s "$API_KEY"', false, 'printf assigning a variable'],
    ['kubectl get secret db -o yaml > s.yaml', false, 'a Secret redirected to a file'],
    ['compgen -e', false, 'names only'],
    ['printenv HOME', false, 'no secret'],
    // Round 45: through variables and substitutions, consumers that may pass it on, and output sent back.
    ['echo "$(cat .env)"', true, 'a substitution that read it, echoed'],
    ['x=$(cat .env); echo "$x"', true, 'a variable assigned from such a substitution'],
    ['t=$GITHUB_TOKEN; echo "$t"', true, 'a variable assigned the secret'],
    ['read -r l < .env; echo "$l"', true, 'a line read into a variable'],
    ['mapfile -t a < .env; printf "%s\\n" "${a[@]}"', true, 'lines read into an array'],
    ['printf -v x %s "$GITHUB_TOKEN"; echo "$x"', true, 'a variable printf assigned'],
    ['for t in $GITHUB_TOKEN; do echo "$t"; done', true, "a loop's variable"],
    ['cat .env | while read -r l; do echo "$l"; done', true, 'piped into a loop that echoes it'],
    ['cat .env | { cat; }', true, 'piped into a group'],
    ['f() { cat; }; cat .env | f', true, 'piped into a function'],
    ['cat .env | env cat', true, 'piped into a wrapper'],
    ['cat .env | /bin/cat', true, 'piped into a copying program by its path'],
    ['echo "$GITHUB_TOKEN" | xargs', true, 'piped into xargs, which echoes'],
    ['x=$(cat .env >&2)', true, 'sent to standard error from a substitution'],
    ['exec 3>&1; x=$(cat .env >&3)', true, 'sent to a descriptor opened on the output'],
    ['cat .env > >(cat)', true, 'into a process substitution'],
    ['cat .env | tee /dev/stderr | wc -l', true, 'teed to standard error mid-pipe'],
    ['cat .env > /proc/self/fd/1', true, 'standard output by another name'],
    ['set -x; t=$GITHUB_TOKEN', true, 'traced by set -x'],
    ['dd if=.env status=none', true, 'dd with no output file'],
    ['cp .env /dev/stdout', true, 'copied onto the output'],
    ['git show HEAD:.env', true, 'git printing a file at a revision'],
    ['sort .env', true, 'sorted, every line whole'],
    ['hexdump -C .env', true, 'dumped with its text beside'],
    ['echo "$GITHUB_TOKEN" | rev', true, 'reversed, which undoes itself'],
    // Decided: grep, and sed, awk or jq whose script may pass a line through whole.
    ['grep KEY .env', true, 'the lines grep matched, whole'],
    ['cat .env | grep KEY', true, 'piped into grep'],
    ['env | grep TOKEN', true, 'the environment, through grep'],
    ["sed 's/^export //' .env", true, 'sed, which prints the lines it leaves alone'],
    ["sed -n '/KEY/p' .env", true, 'sed printing the lines it picks'],
    ["awk -F= '{print $2}' .env", true, 'awk printing a field, which may be the whole value'],
    ["awk '/KEY/' .env", true, 'an awk pattern with no action, which prints the line'],
    ['jq .auths ~/.docker/config.json', true, 'jq printing a value whole'],
    ['cat .env > /dev/stdout | wc -l', false, 'standard output, which is the pipe'],
    ['dd if=.env of=copy', false, 'dd into a file'],
    ['cat .env 1<&-', false, 'standard output closed'],
    ['echo "${#GITHUB_TOKEN}"', false, 'only its length'],
    ['echo "${GITHUB_TOKEN:0:4}"', false, 'only a part'],
    ['echo "${GITHUB_TOKEN//?/*}"', false, 'masked'],
    ['echo "${GITHUB_TOKEN:0}"', true, 'a slice from the start with no length'],
    ['echo "${GITHUB_TOKEN:0:${#GITHUB_TOKEN}}"', true, 'a slice of its whole length'],
    ['echo "${GITHUB_TOKEN/#/}"', true, 'a replacement that changes nothing'],
    ['echo "${GITHUB_TOKEN: -4}"', false, 'its last characters'],
    ['cat .env | read -r l', false, 'piped into read, which prints nothing'],
    ['exec 3< .env; cat <&3', true, 'read through a descriptor the shell opened'],
    ['exec < .env; cat', true, 'standard input opened on it'],
    ['exec 3< notes.txt; cat <&3', false, 'a descriptor on another file'],
    ['exec 3< .env; exec 3<&-; cat <&3', false, 'a descriptor closed before the read'],
    ['exec 3< .env; exec 3> out; cat <&3', false, 'a descriptor opened again for writing'],
  ];
  for (const [source, expected, what] of cases) {
    test(`${what}: ${JSON.stringify(source)} ${expected ? 'prints' : "doesn't print"}`, () =>
      expect(has(source, 'secrets:print')).toBe(expected));
  }

  test('what prints a secret reads it, and what reads one without printing it still reads it', () => {
    for (const [source, printed] of cases) if (printed) expect([source, has(source, 'secrets:read')]).toEqual([source, true]);
    for (const source of ['cat .env > /tmp/x', 'cat .env | wc -l', 'source .env && deploy', 'cut -d= -f1 .env', 'cp .env .env.bak'])
      expect([source, has(source, 'secrets:read')]).toEqual([source, true]);
  });
});

describe('dry runs', () => {
  const rehearsed = (source: string) => {
    const { effects, dryRun } = only(source);
    return { effects: effects.toSorted(), dryRun: dryRun && { ...dryRun, effects: dryRun.effects.toSorted() } };
  };
  const cases: [source: string, effects: Effect[], real?: [text: string, shape: string, effects: Effect[]]][] = [
    [
      'git push --dry-run origin main',
      ['exec:project', 'network:read'],
      ['git push origin main', 'git push <arg> <arg>', ['exec:project', 'network']],
    ],
    ['git push -n', ['exec:project', 'network:read'], ['git push', 'git push', ['exec:project', 'network']]],
    ['git push', ['exec:project', 'network']],
    // git cleans nothing without -f unless clean.requireForce is false, which isn't its default.
    ['git clean -nd', [], ['git clean -f -d', 'git clean --force -d', ['fs:delete']]],
    ['git clean -fdn', [], ['git clean -fd', 'git clean --force -d', ['fs:delete']]],
    ['git add -n .', [], ['git add .', 'git add <arg>', ['fs:write']]],
    ['git rm -n a', [], ['git rm a', 'git rm <arg>', ['fs:delete']]],
    ['rsync -avn src/ dst/', ['network:read'], ['rsync -av src/ dst/', 'rsync --archive --verbose <arg> <arg>', ['fs:write', 'network']]],
    // It still connects to the host.
    [
      'rsync -avn src/ host:/dst',
      ['network'],
      ['rsync -av src/ host:/dst', 'rsync --archive --verbose <arg> <arg>', ['fs:write', 'network']],
    ],
    [
      'rsync -n --log-file=l a/ b/',
      ['fs:write', 'network:read'],
      ['rsync --log-file=l a/ b/', 'rsync --log-file=<v> <arg> <arg>', ['fs:write', 'network']],
    ],
    // `--dry-run` after the command is configuration the spec doesn't name there: `exec:arbitrary`.
    [
      'npm publish --dry-run',
      ['exec:arbitrary', 'exec:project', 'network:read'],
      ['npm publish', 'npm publish', ['exec:project', 'network']],
    ],
    ['npm --dry-run publish', ['exec:project', 'network:read'], ['npm publish', 'npm publish', ['exec:project', 'network']]],
    ['npm publish --dry-run=false', ['exec:arbitrary', 'exec:project', 'network']],
    // It may still push the branch.
    [
      'gh pr create --dry-run --fill',
      ['exec:project', 'network'],
      ['gh pr create --fill', 'gh pr create --fill', ['exec:project', 'network']],
    ],
    ['cargo publish --dry-run', ['exec:project', 'network:read'], ['cargo publish', 'cargo publish', ['exec:project', 'network']]],
    ['kubectl apply -f k8s/ --dry-run=server', ['network:read'], ['kubectl apply -f k8s/', 'kubectl apply --filename=<v>', ['network']]],
    ['kubectl apply -f k8s/ --dry-run=client', ['network:read'], ['kubectl apply -f k8s/', 'kubectl apply --filename=<v>', ['network']]],
    ['kubectl apply -f k8s/ --dry-run=none', ['network']],
    // A file fetched from a URL is fetched all the same.
    [
      'kubectl apply -f https://example.com/x.yaml --dry-run=client',
      ['network'],
      ['kubectl apply -f https://example.com/x.yaml', 'kubectl apply --filename=<v>', ['network']],
    ],
    [
      'helm upgrade --install web ./chart --dry-run',
      ['network:read'],
      ['helm upgrade --install web ./chart', 'helm upgrade --install <arg> <arg>', ['network']],
    ],
    ['helm uninstall web --dry-run=false', ['network']],
    ['terraform plan', ['exec:project', 'network:read'], ['terraform apply', 'terraform apply', ['exec:project', 'network']]],
    // What only a plan takes is left out: `-out tfplan` would make apply apply a plan file.
    [
      'terraform -chdir=infra plan -out tfplan -var x=1',
      ['exec:project', 'fs:write', 'network:read'],
      ['terraform -chdir=infra apply -var x=1', 'terraform apply --chdir=<v> --var=<v>', ['exec:project', 'network']],
    ],
    [
      'terraform state rm -dry-run aws_instance.x',
      ['network:read'],
      ['terraform state rm aws_instance.x', 'terraform state rm <arg>', ['network', 'network:read']],
    ],
    // What the script writes besides, the real run writes too.
    ['git clean -n > list.txt', ['fs:write'], ['git clean -f', 'git clean --force', ['fs:delete', 'fs:write']]],
    // Round 46: npm ignores --dry-run outside the commands that change the installation, pack or publish.
    ['npm --dry-run dist-tag add pkg@1.0.0 latest', ['network']],
    ['npm --dry-run pkg set description=x', ['fs:write']],
    ['npm --dry-run run deploy', ['exec:project']],
    ['npm --dry-run install', ['exec:project', 'network:read'], ['npm install', 'npm install', ['exec:project', 'fs:write', 'network']]],
    // Words that would read as another command without the dry run: one `n` is the value of `-e`.
    ['git clean -n -fen -x', ['fs:delete']],
    ['git push -n -o -n origin main', ['exec:project', 'network']],
    // It stores the objects it downloads.
    ['git fetch --dry-run origin', ['fs:write', 'network:read'], ['git fetch origin', 'git fetch <arg>', ['fs:write', 'network:read']]],
    // The chart's dependencies are downloaded into it.
    [
      'helm install x ./chart --dry-run --dependency-update',
      ['fs:write', 'network:read'],
      ['helm install x ./chart --dependency-update', 'helm install --dependency-update <arg> <arg>', ['fs:write', 'network']],
    ],
    // A plugin needn't honor it.
    ['kubectl myplugin --dry-run=client', ['exec:arbitrary', 'network']],
  ];
  for (const [source, effects, real] of cases) {
    test(JSON.stringify(source), () =>
      expect(rehearsed(source)).toEqual({ effects, dryRun: real && { text: real[0], shape: real[1], effects: real[2] } }),
    );
  }
});

describe('a tilde in a word shaped like an assignment', () => {
  // Outside POSIX mode Bash expands it after the `=` or a `:`, as an argument too: HOME may only be known at run time.
  const argv = (source: string) =>
    analyze(source, { cwd: '/repo' })
      .invocations.at(-1)!
      .argv.map((arg) => arg.kind);
  test.each([
    ['echo a=~/a', ['static', 'dynamic']],
    ['echo A_1=x:~/b', ['static', 'dynamic']],
    ['echo a=\'q\':~/b a="$x":~ b=~x=~:~', ['static', 'dynamic', 'dynamic', 'dynamic']],
    ['declare x=a:~/b; echo "$x"', ['static', 'dynamic']],
    ['echo core.x=~/a "a=~/b"', ['static', 'static', 'static']],
  ] as const)('%s', (source, kinds) => expect(argv(source)).toEqual([...kinds]));
});

describe('a program the analysis leaves unknown covers only its own call', () => {
  test.each([
    ["bash -c '(exec -a pkill pgrep x); cat notes.txt'", ['rm', 'notes.txt'], []],
    ["eval '(exec -a pkill pgrep x); cat notes.txt'", ['rm', 'notes.txt'], []],
    ["trap '(exec -a k pgrep a); cat notes' EXIT", ['rm', 'notes'], []],
    ["eval 'f() { cat notes; }; g() { (exec -a k pgrep a); }'; f; g", ['rm', 'notes'], []],
    ['(exec -a myfind find . -exec ls {} +)', ['rm', '-rf', '/'], ['find']],
    ['hash -p "$P" find; find . -name \'*.log\' -exec ls {} +', ['rm', '-rf', '/home/u'], ['find']],
    ['(exec -a xenv env FOO=1 ls -la)', ['rm', '-la'], ['env']],
  ] as const)('%s', (source, argv, via) => expect(covers(analyze(source), [...argv], [...via])).toBe(false));
  test.each([
    ['(exec -a pkill pgrep x)', ['pkill', 'x']],
    ['hash -p "$P" find; find . -name x', ['anything', '.', '-name', 'x']],
  ] as const)('%s still covers its own call', (source, argv) => expect(covers(analyze(source), [...argv])).toBe(true));
});

test("a tilde covers what Bash expands it to, under the run's home or any", () => {
  const known = analyze('ls ~ ~/x', { env: { HOME: '/home/u' } });
  expect(covers(known, ['ls', '/home/u', '/home/u/x'])).toBe(true);
  expect(covers(known, ['ls', '~', '~/x'])).toBe(true);
  expect(covers(known, ['ls', '/home/v', '/home/u/x'])).toBe(false);
  const unknown = analyze('cat ~/f');
  expect(covers(unknown, ['cat', '/root/f'])).toBe(true);
  expect(covers(unknown, ['cat', '/root/g'])).toBe(false);
});

test('words that may split are matched without backtracking', () => {
  const split = analyze(`x=$(cat f); if false; then /usr/bin/true ${'$x '.repeat(14)}Z; fi`);
  const words = Array.from({ length: 60 }, () => 'a');
  const started = Date.now();
  expect(covers(split, ['true', ...words])).toBe(false);
  expect(covers(split, ['true', ...words, 'Z'])).toBe(true);
  expect(covers(split, ['true', 'Z'])).toBe(true);
  expect(Date.now() - started).toBeLessThan(1000);
  const mixed = analyze('x=$(cat f); /usr/bin/true a $x b "$x" c');
  expect(covers(mixed, ['true', 'a', 'b', 'q', 'c'])).toBe(true);
  expect(covers(mixed, ['true', 'a', '1', '2', 'b', 'q', 'c'])).toBe(true);
  expect(covers(mixed, ['true', 'a', 'b', 'c'])).toBe(false);
  expect(covers(mixed, ['true', 'a', 'b', 'q', 'c', 'd'])).toBe(false);
});

test("find's starting points go on past a ) or a comma, which are paths among them", () => {
  const starts = (source: string) => values(analyze(source).invocations[0]!.reads);
  expect(starts("find . ')' /etc -delete")).toEqual(['.', ')', '/etc']);
  expect(starts('find a , b -print')).toEqual(['a', ',', 'b']);
  expect(starts("find a '(' -name x ')'")).toEqual(['a']);
});

describe('a filesystem that could answer and does not', () => {
  const repository = {
    '/p/.git/HEAD': 'ref: refs/heads/main\n',
    '/p/.git/config': '[core]\n\tbare = false\n',
    '/p/.git/objects/x': '',
    '/p/.git/refs/x': '',
  };

  test("a link's place it doesn't know may be a secret's", () => {
    const fs = snapshot({
      files: { '/p/docs/a.md': '', '/p/docs/notes': '' },
      directories: { '/p': ['docs'], '/p/docs': ['a.md', 'notes'] },
      realpaths: { '/p': '/p', '/p/docs': '/p/docs', '/p/docs/a.md': '/p/docs/a.md' },
    });
    expect(check('cat docs/*', recommended, { cwd: '/p', fs }).decision).toBe('ask');
    const known = snapshot({
      files: { '/p/docs/a.md': '', '/p/docs/notes': '' },
      directories: { '/p': ['docs'], '/p/docs': ['a.md', 'notes'] },
      realpaths: { '/p': '/p', '/p/docs': '/p/docs', '/p/docs/a.md': '/p/docs/a.md', '/p/docs/notes': '/p/docs/notes' },
    });
    expect(check('cat docs/*', recommended, { cwd: '/p', fs: known }).decision).toBe('allow');
  });

  test("git's own files, where one may be a link it doesn't know of", () => {
    const fs = {
      readFile: (path: string) => (repository as Record<string, string>)[path] ?? null,
      readdir: listing(Object.keys(repository)),
      realpath: (path: string) =>
        path.endsWith('/MERGE_MSG') ? undefined : path in repository || path === '/p' || path === '/p/.git' ? path : null,
    };
    const kinds = analyze('git status', { cwd: '/p', fs }).findings.map((finding) => finding.kind);
    expect(kinds).toContain('unknown-file');
  });

  test('a loop of links or a name too long is not known, and asks; a device is never read', () => {
    const loop = Object.assign(new Error('ELOOP: too many symbolic links'), { code: 'ELOOP' });
    const fs = {
      readFile: (path: string) => {
        if (path.startsWith('/dev/')) throw new Error(`read ${path}`);
        if (path === '/p/package.json') throw loop;
        return null;
      },
      realpath: (path: string) => path,
    };
    expect(check('npm test', recommended, { cwd: '/p', fs }).decision).toBe('ask');
    expect(check('git config -f /dev/zero --list', recommended, { cwd: '/p', fs }).decision).toBe('ask');
  });
});

describe('a git directory by another name', () => {
  const tree = (files: Record<string, string>, links: Record<string, string> = {}) => {
    const dirs = new Set(
      Object.keys(files).flatMap((path) => path.split('/').map((_, index, parts) => parts.slice(0, index).join('/') || '/')),
    );
    return {
      readFile: (path: string) => files[path] ?? null,
      realpath: (path: string) => links[path] ?? (path in files || dirs.has(path) ? path : null),
    };
  };
  const config = '[core]\n\tbare = false\n';
  const decision = (source: string, fs: ReturnType<typeof tree>) => check(source, recommended, { cwd: '/repo', fs }).decision;

  test('a write into the directory a `.git` file names asks', () => {
    const fs = tree({
      '/repo/.git': 'gitdir: store/repo.git\n',
      '/repo/store/repo.git/HEAD': 'ref: refs/heads/main\n',
      '/repo/store/repo.git/config': `${config}[remote "origin"]
	url = https://ci:abcdef0123456789@example.invalid/r.git
`,
    });
    for (const source of [
      "echo 'touch m' > store/repo.git/hooks/pre-commit",
      'echo x >> store/repo.git/config',
      'cp a store/repo.git/hooks/post-checkout',
      'mkdir -p store/repo.git/hooks',
      'cd store/repo.git && echo x > hooks/pre-commit',
    ])
      expect([source, decision(source, fs)]).toEqual([source, 'ask']);
    expect(decision('echo x > store/notes.txt', fs)).toBe('allow');
    expect(decision('cat store/repo.git/config', fs)).toBe('ask');
  });

  test("a write into a bare repository, or a worktree's directory, asks", () => {
    const fs = tree({
      '/repo/repo.git/HEAD': 'ref: refs/heads/main\n',
      '/repo/store/main.git/worktrees/wt/HEAD': '0123456789012345678901234567890123456789\n',
      '/repo/docs/HEAD': 'the head of the document\n',
    });
    expect(decision('echo x > repo.git/hooks/pre-receive', fs)).toBe('ask');
    expect(decision('echo x > store/main.git/worktrees/wt/commondir', fs)).toBe('ask');
    expect(decision('echo x > docs/notes.txt', fs)).toBe('allow');
  });

  test("a write to a file the repository's config includes, or under a linked hooks directory, asks", () => {
    const included = tree({ '/repo/.git/config': '[include]\n\tpath = ../gitconfig.local\n', '/repo/gitconfig.local': '' });
    expect(decision('echo x >> gitconfig.local', included)).toBe('ask');
    expect(decision('echo x >> other.local', included)).toBe('allow');
    const linked = tree({ '/repo/.git/config': config, '/repo/githooks/pre-commit': '' }, { '/repo/.git/hooks': '/repo/githooks' });
    expect(decision('echo x > githooks/post-index-change', linked)).toBe('ask');
    expect(decision('echo x > hooks.txt', linked)).toBe('allow');
  });

  test('every `HEAD` git takes makes a git directory', () => {
    for (const head of ['ref:refs/heads/main\n', 'ref:\trefs/heads/main\n', '0123456789ABCDEF0123456789ABCDEF01234567\n']) {
      const fs = tree({ '/repo/.git': 'gitdir: store/repo.git\n', '/repo/store/repo.git/HEAD': head });
      expect([head, decision('cp a store/repo.git/hooks/post-index-change', fs)]).toEqual([head, 'ask']);
    }
    // A symlink to a branch with no file: nothing to read, and no real path.
    const plain = tree({ '/repo/.git': 'gitdir: store/repo.git\n', '/repo/store/repo.git/config': config });
    const dangling = { ...plain, realpath: (path: string) => (path === '/repo/store/repo.git/HEAD' ? undefined : plain.realpath(path)) };
    expect(check('cp a store/repo.git/hooks/post-index-change', recommended, { cwd: '/repo', fs: dangling }).decision).toBe('ask');
    expect(decision('cp a store/notes.txt', plain)).toBe('allow');
  });

  describe('through symlinks, and from a directory below', () => {
    /** A tree whose `links` are symlinks to directories, followed in every path. */
    const linkedTree = (files: Record<string, string>, links: Record<string, string>) => {
      const real = (path: string): string => {
        const link = Object.keys(links).find((from) => path === from || path.startsWith(`${from}/`));
        return link === undefined ? path : real(links[link] + path.slice(link.length));
      };
      const plain = tree(files);
      return { readFile: (path: string) => plain.readFile(real(path)), realpath: (path: string) => plain.realpath(real(path)) };
    };
    const files = {
      '/repo/.git/HEAD': 'ref: refs/heads/main\n',
      '/repo/.git/config': '[include]\n\tpath = ../conf/git.cfg\n',
      '/repo/conf/git.cfg': '',
      '/repo/conf/hooks/pre-commit': '',
      '/repo/notes.txt': '',
    };
    const links = { '/repo/.git/hooks': '/repo/conf/hooks', '/links/repo': '/repo', '/repo/gh': '/repo/conf/hooks' };
    const fs = linkedTree(files, links);
    const from = (cwd: string, source: string) => [cwd, source, check(source, recommended, { cwd, fs }).decision];

    test('a working directory reached through a symlink', () => {
      for (const source of ['echo x >> conf/git.cfg', 'cp a conf/hooks/post-index-change', 'cp a conf/hooks'])
        expect(from('/links/repo', source)).toEqual(['/links/repo', source, 'ask']);
      expect(from('/links/repo', 'echo x >> notes.txt')[2]).toBe('allow');
    });

    test('a second symlink into the hooks directory', () => {
      expect(from('/repo', 'cp a gh/post-index-change')[2]).toBe('ask');
    });

    test('a working directory below the repository', () => {
      for (const source of ['echo x >> git.cfg', 'cp a hooks/post-index-change'])
        expect(from('/repo/conf', source)).toEqual(['/repo/conf', source, 'ask']);
      expect(from('/repo/conf', 'echo x >> notes.txt')[2]).toBe('allow');
    });

    test('the hooks of a git directory a `.git` file names', () => {
      const named = linkedTree(
        { '/repo/.git': 'gitdir: store/repo.git\n', '/repo/store/repo.git/HEAD': 'ref: refs/heads/main\n', '/repo/ghooks/pre-commit': '' },
        { '/repo/store/repo.git/hooks': '/repo/ghooks' },
      );
      expect(decision('cp a ghooks/post-index-change', named)).toBe('ask');
      expect(decision('cp a notes.txt', named)).toBe('allow');
    });
  });

  describe('the git directory, found as git finds it', () => {
    const head = 'ref: refs/heads/main\n';
    const including = (path: string) => `[include]\n\tpath = ${path}\n`;
    const from = (cwd: string, source: string, fs: object) => check(source, recommended, { cwd, fs }).decision;

    test('a `.git` file is read as written: no tilde, no blanks trimmed', () => {
      const tilde = tree({
        '/repo/.git': 'gitdir: ~/r.git\n',
        '/repo/~/r.git/HEAD': head,
        '/repo/~/r.git/config': including('../../inc.cfg'),
      });
      expect(decision('echo x >> inc.cfg', tilde)).toBe('ask');
      const spaced = tree({
        '/repo/.git': 'gitdir: store/r.git \n',
        '/repo/store/r.git /HEAD': head,
        '/repo/store/r.git /config': including('../../inc.cfg'),
      });
      expect(decision('echo x >> inc.cfg', spaced)).toBe('ask');
      expect(decision('echo x >> other.cfg', spaced)).toBe('allow');
    });

    test('a `.git` git rejects is passed, and a bare repository is one', () => {
      const outer = tree({
        '/repo/.git/HEAD': head,
        '/repo/.git/objects/pack/x': '',
        '/repo/.git/refs/heads/main': '',
        '/repo/.git/config': including('../inner/x.cfg'),
        '/repo/inner/.git/HEAD': head,
        '/repo/inner/notes.txt': '',
      });
      expect(from('/repo/inner', 'echo x >> x.cfg', outer)).toBe('ask');
      expect(from('/repo/inner', 'echo x >> notes.txt', outer)).toBe('allow');
      const bare = tree({ '/repo/HEAD': head, '/repo/config': including('a/b/c/d/e/f/g/inc.cfg') });
      expect(decision('echo x >> a/b/c/d/e/f/g/inc.cfg', bare)).toBe('ask');
    });

    test("a submodule's git directory, and an include with a `$` in its name", () => {
      const files = {
        '/repo/.git/HEAD': head,
        '/repo/.git/modules/libs/mod/HEAD': head,
        '/repo/.git/modules/libs/mod/config': including('../../../../sinc.cfg'),
        '/repo/notes.txt': '',
      };
      const plain = tree(files);
      const listed = {
        ...plain,
        readdir: (path: string) => {
          const names = Object.keys(files).filter((each) => each.startsWith(`${path}/`));
          return names.length === 0 ? null : [...new Set(names.map((each) => each.slice(path.length + 1).split('/')[0]!))];
        },
      };
      expect(from('/repo', 'echo x >> sinc.cfg', listed)).toBe('ask');
      expect(from('/repo', 'echo x >> notes.txt', listed)).toBe('allow');
      const dollar = tree({ '/repo/.git/HEAD': head, '/repo/.git/config': including('../a$b.cfg') });
      expect(decision("echo x >> 'a$b.cfg'", dollar)).toBe('ask');
    });

    test('a config named from a directory only known at run time', () => {
      const fs = tree({
        '/repo/.git/HEAD': head,
        '/repo/.git/config': '[remote "origin"]\n\turl = https://ci:abcdef0123456789@example.invalid/r.git\n',
      });
      for (const source of ['cat "$(git rev-parse --show-toplevel)/.git/config"', 'cat "$PWD/.git/config"'])
        expect([source, decision(source, fs)]).toEqual([source, 'ask']);
      const clean = tree({ '/repo/.git/HEAD': head, '/repo/.git/config': config });
      expect(decision('cat "$PWD/.git/config"', clean)).toBe('allow');
    });
  });

  describe('a git alias for a git command', () => {
    const repository = { '/repo/.git/HEAD': 'ref: refs/heads/main\n', '/repo/.git/objects/x': '', '/repo/.git/refs/x': '' };
    const aliases = [
      '[alias]',
      'st = status --short',
      'ST2 = status',
      'l = log --oneline',
      'n1 = st',
      'l1 = l2',
      'l2 = l1',
      'log = push --force',
      "q = log --format='%s x' -1",
      'pf = push --force',
      'rh = reset --hard',
      'cm = commit -m',
      'pg = -c core.pager=less log',
      'em =',
      "uq = log 'x",
      'both = status',
      '[alias "both"]',
      'command = push',
      '[alias "sub"]',
      'command = status',
      '[include]',
      'path = more.cfg',
      '',
    ].join('\n');
    const fs = tree({ ...repository, '/repo/.git/config': aliases, '/repo/.git/more.cfg': '[alias]\n\tinc = status\n' });
    const env = { cwd: '/repo', fs, env: { HOME: '/h' } };
    const decided = (sources: string[], files = fs) =>
      sources.map((source) => [source, check(source, recommended, { ...env, fs: files }).decision]);
    const all = (sources: string[], verdict: string) => sources.map((source) => [source, verdict]);

    test('is read as the command it stands for, with the words typed as its argv', () => {
      const [invocation] = analyze('git st -- a.txt', env).invocations;
      expect(invocation!.subcommands).toEqual(['status']);
      expect(invocation!.unknownSubcommand).toBeUndefined();
      expect(invocation!.argv.map((arg) => (arg.kind === 'static' ? arg.value : '?'))).toEqual(['git', 'st', '--', 'a.txt']);
      const allows = [
        'git st',
        'git ST',
        'git st2',
        'git l -5',
        'git n1',
        'git q',
        'git sub',
        'git inc',
        'git --no-pager l',
        'git -C /repo st',
        'git -c alias.zz=status zz',
        'x=st; git $x',
        'git cm msg',
        // Git's own command, whatever an alias of its name says.
        'git log',
      ];
      expect(decided(allows)).toEqual(all(allows, 'allow'));
      expect(decided(['git pf', 'git rh'])).toEqual([
        ['git pf', check('git push --force', recommended, env).decision],
        ['git rh', check('git reset --hard', recommended, env).decision],
      ]);
      expect(check('git pf', recommended, env).decision).not.toBe('allow');
    });

    test('is left unknown where git may read another, or none', () => {
      const asks = [
        'git nope',
        'git l1',
        'git em',
        'git uq',
        'git both',
        'git pg',
        'git -c alias.st=push st',
        'git -c "alias.st=$x" st',
        'git -c include.path=/tmp/x.cfg st',
        'git --git-dir=/x st',
        'git -C "$d" st',
        'GIT_CONFIG_COUNT=1 git st',
        'export GIT_DIR=/x; git st',
        'env GIT_CONFIG_GLOBAL=/tmp/x git st',
        'PATH=/tmp/bin:$PATH git st',
        'git config alias.st "!touch x"; git st',
        'echo "[alias] st = push" >> .git/config; git st',
        'cd /; git st',
      ];
      expect(decided(asks)).toEqual(all(asks, 'ask'));
    });

    test("by every config git reads: the user's, an include git may take, and a program of that name", () => {
      const local = (text: string) => ({ ...repository, '/repo/.git/config': text });
      const user = tree({ ...local('[core]\n\tbare = false\n'), '/h/.gitconfig': '[alias]\n\tst = status\n' });
      expect(decided(['git st'], user)).toEqual([['git st', 'allow']]);
      const differ = tree({ ...local('[alias]\n\tst = push --force\n'), '/h/.gitconfig': '[alias]\n\tst = status\n' });
      const maybe = tree({
        ...local('[alias]\n\tst = status\n[includeIf "onbranch:x"]\n\tpath = c.cfg\n'),
        '/repo/.git/c.cfg': '[alias]\n\tst = push\n',
      });
      const program = tree({ ...local('[alias]\n\tst = status\n'), '/usr/bin/git-st': '#!/bin/sh\n' });
      const shell = tree(local('[alias]\n\tst = !echo x\n'));
      const unread = {
        ...tree(local('[alias]\n\tst = status\n')),
        readFile: (path: string) => (path === '/h/.gitconfig' ? undefined : null),
      };
      for (const files of [differ, maybe, program, shell]) expect(decided(['git st'], files)).toEqual([['git st', 'ask']]);
      expect(check('git st', recommended, { ...env, fs: unread }).decision).toBe('ask');
      // With no filesystem, no config is read.
      expect(check('git st', recommended, { cwd: '/repo', env: { HOME: '/h' } }).decision).toBe('ask');
    });
  });

  test("a filesystem that doesn't say whether a `HEAD` is there asks", () => {
    const fs = { readFile: (path: string) => (path.endsWith('/HEAD') ? undefined : null), realpath: (path: string) => path };
    expect(check('echo x > out.txt', recommended, { cwd: '/repo', fs }).decision).toBe('ask');
  });
});

describe("the manual's macro files in the home directory", () => {
  const fs = (files: Record<string, string>) => ({
    readFile: (path: string) => files[path] ?? null,
    realpath: (path: string) => (path in files || path === '/home/me' ? path : null),
  });
  const decision = (source: string, files: Record<string, string>) =>
    check(source, recommended, { cwd: '/home/me', env: { HOME: '/home/me' }, fs: fs(files) }).decision;

  test('git help asks when one is there, or the script wrote one', () => {
    const planted = { '/home/me/an.tmac': '.so /home/me/.ssh/id_rsa\n' };
    for (const source of ['git help log', 'git log --help', 'git help -m log']) {
      expect([source, decision(source, planted)]).toEqual([source, 'ask']);
      expect([source, decision(source, {})]).toEqual([source, 'allow']);
    }
    expect(decision('git log -1', planted)).toBe('allow');
    expect(decision('printf \'.so %s/.ssh/id_rsa\\n\' "$HOME" > man.local; git help log', {})).toBe('ask');
    expect(decision('echo x > an.tmac', {})).toBe('ask');
    expect(decision('echo x > notes.txt', {})).toBe('allow');
  });
});

describe('secrets the filesystem shows, from a directory that may not be the one', () => {
  const files: Record<string, string> = {
    '/repo/.env': 'FAKE_TOKEN=ab-cd.ef',
    '/repo/config/secrets.yml': 'api_key: FAKE',
    '/repo/config/app.yml': 'a: 1',
    '/repo/src/a.ts': '',
    '/repo/docs/readme.md': '',
    '/repo/notes.txt': '',
    '/h/.aws/credentials': 'x',
  };
  const links: Record<string, string> = { '/repo/docs/notes': '/repo/.env', '/repo/awsdir': '/h/.aws', '/repo/top': '/repo/.env' };
  const linked = (files: Record<string, string>, links: Record<string, string>) => {
    const dirs = new Set(
      Object.keys(files).flatMap((path) => path.split('/').map((_, index, parts) => parts.slice(0, index).join('/') || '/')),
    );
    const real = (path: string): string => {
      const link = Object.keys(links).find((from) => path === from || path.startsWith(`${from}/`));
      return link === undefined ? path : real(links[link] + path.slice(link.length));
    };
    return {
      readFile: (path: string) => files[real(path)] ?? null,
      realpath: (path: string) => (real(path) in files || dirs.has(real(path)) ? real(path) : null),
      readdir: (path: string) => {
        const dir = real(path);
        if (!dirs.has(dir)) return null;
        const under = `${dir === '/' ? '' : dir}/`;
        const names = [...Object.keys(files), ...Object.keys(links)].filter((each) => each.startsWith(under));
        return [...new Set(names.map((each) => each.slice(under.length).split('/')[0]!))];
      },
    };
  };
  const fs = linked(files, links);
  const decisions = (sources: string[], cwd = '/repo', files = fs) =>
    sources.map((source) => [source, check(source, recommended, { cwd, fs: files, env: { HOME: '/h' } }).decision]);
  const all = (sources: string[], decision: string) => sources.map((source) => [source, decision]);

  test('after a `cd` that may fail, listings and symlinks still count', () => {
    const asks = [
      'cd src; cat ../config/*',
      'cd src || exit; cat ../config/*',
      'cd src; cat /repo/config/*',
      'cd docs; cat notes',
      'cd src; cat ../docs/notes',
      'cd src; cat /repo/awsdir/credentials',
      'cd src; echo "$(< ../docs/notes)"',
    ];
    expect(decisions(asks)).toEqual(all(asks, 'ask'));
    const allows = ['cd src; cat a.ts', 'cd src; cat ../notes.txt', 'cd docs; cat readme.md', 'cd src; ls'];
    expect(decisions(allows)).toEqual(all(allows, 'allow'));
  });

  test('a directory copied or moved holds its secrets under the new name', () => {
    const asks = [
      'mv config cfg; cat cfg/*',
      'cp -r config c2; cat c2/*',
      'mv config docs; cat docs/*/*',
      'cp -R config docs; cat docs/config/*',
      'mv config/ docs/; cat docs/config/*',
      'mv docs d; cat d/*',
      'mv config a; mv a b; cat b/*',
    ];
    expect(decisions(asks)).toEqual(all(asks, 'ask'));
    const allows = ['mkdir -p build && cp notes.txt build/ && cat build/*', 'cp -r src s2; cat s2/*', 'cp -r config c2; cat src/*'];
    expect(decisions(allows)).toEqual(all(allows, 'allow'));
  });

  test('the directory a `cd` left, and each one a pattern names', () => {
    const asks = [
      'cd nope; cat top',
      'cd src; cat top',
      'cd "$d"; cat top',
      'cd d*; cat notes',
      'cd */ && cat notes',
      'cd nope; cd docs; cat notes',
      'cd src; cd ../docs; cat notes',
    ];
    expect(decisions(asks)).toEqual(all(asks, 'ask'));
    const allows = [
      'cd nope; cat notes.txt',
      'cd d*; cat readme.md',
      'cd */; cat *.md',
      'cd "$d"; cat notes.txt',
      'cd src; cd ../docs; cat readme.md',
    ];
    expect(decisions(allows)).toEqual(all(allows, 'allow'));
  });

  test('by names alone, the directory a `cd` left is one the shell may still be in', () => {
    const from = (source: string) => check(source, recommended, { cwd: '/h/.ssh', env: { HOME: '/h' } }).decision;
    expect(from('cd /tmp; cat mykey')).toBe('ask');
    expect(from('cd /tmp && cat mykey')).toBe('allow');
  });

  test('a pattern into what `tar` extracted may match a secret', () => {
    const reads = (source: string) =>
      analyze(source, { cwd: '/repo', fs, env: { HOME: '/h' } })
        .invocations.at(-1)!
        .effects.includes('secrets:read');
    for (const source of [
      'tar -xf a.tar -C out; cat out/*',
      'tar -xf a.tar; cat src/*',
      'tar xPf a.tar -C out; cat docs/*.md',
      'cd src; tar -xf ../a.tar; cat ../docs/*.md',
    ])
      expect([source, reads(source)]).toEqual([source, true]);
    for (const source of ['tar -tf a.tar; cat src/*', 'tar -cf a.tar src; cat src/*', 'tar -xf a.tar -C out; cat docs/*.md'])
      expect([source, reads(source)]).toEqual([source, false]);
  });

  test('a `..` from a working directory that is a symlink leads up from where the symlink does', () => {
    const repository = linked(
      {
        '/r/ord/.git/HEAD': 'ref: refs/heads/main\n',
        '/r/ord/.git/config': '[include]\n\tpath = ../tok.cfg\n',
        '/r/ord/tok.cfg': '[remote "origin"]\n\turl = https://ci:abcdef0123456789@example.invalid/r.git\n',
        '/r/ord/notes.txt': '',
        '/r/ord/sub/a.txt': '',
        '/r/links/plain.cfg': '',
      },
      { '/r/links/sub': '/r/ord/sub' },
    );
    const asks = [
      'cat ../tok.cfg',
      'cat ~+/../tok.cfg',
      'cat "$PWD/../tok.cfg"',
      'cat ../*.cfg',
      'cat ~+/../*.cfg',
      'grep -r url ..',
      'grep -r url ~+/..',
    ];
    expect(decisions(asks, '/r/links/sub', repository)).toEqual(all(asks, 'ask'));
    const allows = ['cat ../notes.txt', 'cat ~+/../notes.txt', 'cat "$PWD/../notes.txt"', 'cat ../*.txt', 'cat a.txt', 'grep -r a .'];
    expect(decisions(allows, '/r/links/sub', repository)).toEqual(all(allows, 'allow'));
  });
});
