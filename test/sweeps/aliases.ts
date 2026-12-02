// Differential sweep of alias expansion against real Bash, with operators, reserved words, quoted words, newlines,
// redefinitions, function bodies and command substitutions: bun test/sweeps/aliases.ts [count] [seed] [verbose]
// What ran is read from Bash's xtrace; everything run is echo, true, a function, or a command that doesn't exist.
// A mismatch is a command that ran and wasn't predicted; `EXTRA=1` prints the cases that predicted more than ran.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { analyze } from '#src/index.ts';

const count = Number(process.argv[2] ?? 500);
let seed = Number(process.argv[3] ?? 1);
const verbose = Number(process.argv[4] ?? 12);
const rnd = (n: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return (seed >>> 8) % n;
};
const pick = <T>(xs: T[]) => xs[rnd(xs.length)]!;
const names = ['a', 'b', 'c', 'd'];
const tokens = [
  ...names,
  ...names,
  ...names,
  'echo',
  'echo',
  'zz',
  "'a'",
  '"b"',
  '\\c',
  'x=1',
  ';',
  '|',
  '!',
  'time',
  '>/dev/null',
  '\n',
  '#',
  'true',
];
const seps = [' ', ' ', ' ', '  ', '\t', ''];
const tails = ['', '', ' ', ' ', '\t', '  ', '\n'];
const quote = (s: string) =>
  `$'${s
    .replace(/[\\']/g, (c) => `\\${c}`)
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')}'`;
const value = () => {
  let v = pick(tokens);
  for (let k = rnd(4); k > 0; k--) v += pick(seps) + pick(tokens);
  return v + pick(tails);
};
const commandLine = () => {
  let command = pick([...names, ...names, '"echo"', 'echo']);
  for (let k = rnd(4); k > 0; k--) command += pick([' ', ' ', '; ', ' | ']) + pick([...names, ...names, 'zz', "'a'", 'x=1']);
  return command;
};
mkdirSync('/tmp/bgp/aliasweep', { recursive: true });
let mismatches = 0;
let extra = 0;
let skipped = 0;
let syntax = 0;
const why = new Map<string, number>();
const byKind = new Map<string, number>();
// `:` is what the analysis runs for a command of redirections alone.
const ignored = new Set(['shopt', 'alias', 'set', 'f', 'PS4', 'time', ':']);
for (let i = 0; i < count; i++) {
  const lines = ['shopt -s expand_aliases', "PS4='+ '", 'set -x'];
  for (const name of names) if (rnd(6) !== 0) lines.push(`alias ${name}=${quote(value())}`);
  const shape = rnd(5);
  if (shape === 0) lines.push(`f() { ${commandLine()}\n}`, 'f');
  if (shape === 1) lines.push(`echo $(${commandLine()})`);
  lines.push(commandLine());
  if (shape === 2) lines.push(`alias ${pick(names)}=${quote(value())}`, commandLine());
  const source = lines.join('\n');
  const analysis = analyze(source, { cwd: '/tmp/bgp/aliasweep', env: { PATH: '/usr/bin:/bin' } });
  const ran = spawnSync('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', 'bash', '--noprofile', '--norc', '-c', source], {
    cwd: '/tmp/bgp/aliasweep',
    encoding: 'utf8',
  });
  // A syntax error stops Bash's run there: what the analysis follows after it isn't compared.
  if (/syntax error/.test(ran.stderr)) {
    syntax++;
    continue;
  }
  if (analysis.findings.length > 0) {
    skipped++;
    for (const kind of new Set(analysis.findings.map((finding) => finding.kind))) byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
    for (const finding of analysis.findings) {
      const key = finding.message.replace(/`[^`]*`/g, '_');
      why.set(key, (why.get(key) ?? 0) + 1);
    }
    continue;
  }
  const predicted = analysis.invocations
    .filter((inv) => !ignored.has(inv.program ?? ''))
    .map((inv) => [inv.program ?? '?', ...inv.argv.slice(1).map((arg) => (arg.kind === 'static' ? arg.value : '?'))]);
  // `time` where it isn't the reserved word (after a pipe or a redirection) is a command, not found here, that the
  // parser reads as the reserved word: what it would run is any of its words on.
  const timed = new Set<string[]>();
  const real = ran.stderr
    .split('\n')
    .filter((line) => /^\++ /.test(line))
    .map((line) => {
      const words = line
        .replace(/^\++ /, '')
        .split(' ')
        .map((word) => word.replace(/^'(.*)'$/, '$1'));
      // Assignments before the command (a word like one that's a command isn't found).
      const command = words.findIndex((w) => !/^[A-Za-z_]\w*=/.test(w) || ran.stderr.includes(`: ${words[0]}: command not found`));
      const rest = command === -1 ? [] : words.slice(command);
      if (rest[0] === 'time') timed.add(rest);
      return rest;
    })
    .filter((words) => words.some((w) => w !== 'time' && w !== '-p') && (timed.has(words) || !ignored.has(words[0]!)));
  // A dynamic argument (`?`) may be any number of words.
  const exact = (p: string[], r: string[]): boolean =>
    p.length === 0
      ? r.length === 0
      : p[0] === '?'
        ? exact(p.slice(1), r) || (r.length > 0 && exact(p, r.slice(1)))
        : r[0] === p[0] && exact(p.slice(1), r.slice(1));
  // The most of its words a prediction fits is the one: `time d echo a` is `d echo a` before it is `a`.
  const fits = (p: string[], r: string[], k: number) => exact(p, r.slice(k));
  // Every command that ran was predicted. One predicted that didn't run (past a `||` the analysis can't decide) is
  // counted apart: it isn't missed.
  const left = [...predicted];
  const covered = real.every((r) => {
    const starts = timed.has(r) ? r.map((_, at) => at) : [0];
    const k = starts.map((at) => left.findIndex((p) => fits(p, r, at))).find((at) => at !== -1) ?? -1;
    if (k === -1) return false;
    left.splice(k, 1);
    return true;
  });
  const report = (title: string) =>
    console.log(
      `--- ${title}\n${source}\npredicted ${JSON.stringify(predicted.map((p) => p.join(' ')))}\nreal      ${JSON.stringify(real.map((r) => r.join(' ')))}`,
    );
  if (!covered) {
    mismatches++;
    if (mismatches <= verbose) report('mismatch');
  } else if (left.length > 0) {
    extra++;
    if (process.env.EXTRA && extra <= verbose) report('more predicted');
  }
}
if (process.env.WHY) console.log([...why].sort((a, b) => b[1] - a[1]).slice(0, 15));
const kinds = [...byKind].map(([kind, n]) => `${kind} ${n}`).join(', ');
console.log(
  `${count} cases, ${syntax} with a syntax error in Bash, ${skipped} skipped for findings (${kinds}), ${mismatches} mismatches, ${extra} with more predicted than ran`,
);
if (mismatches > 0) process.exitCode = 1;
