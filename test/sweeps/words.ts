// Differential sweep of word expansion against real Bash: bun test/sweeps/words.ts [count] [seed] [verbose] [stages]
// Each case sets variables, arrays, IFS, positionals and options, then runs `/usr/bin/printf '%s\0' S WORDS…`. What
// Bash passed is read from its output; what the analysis predicted is the printf invocation's argv. Only cases where
// every predicted argument is static and there are no findings are compared.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { analyze } from '#src/index.ts';

const count = Number(process.argv[2] ?? 500);
let seed = Number(process.argv[3] ?? 1);
const verbose = Number(process.argv[4] ?? 12);
const stages = new Set((process.argv[5] ?? 'q,b,p,o,a,s,i,m,x').split(','));
const rnd = (n: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return (seed >>> 8) % n;
};
const pick = <T>(xs: T[]) => xs[rnd(xs.length)]!;
const quote = (s: string) =>
  `$'${s
    .replace(/[\\']/g, (c) => `\\${c}`)
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')}'`;

const HOME = '/tmp/bgp/h';
const CWD = '/tmp/bgp/ws';
const values = [
  '',
  '',
  ' ',
  'a b',
  ' a  b ',
  'x:y',
  'a:b:',
  ':a::b',
  'ab',
  'abc',
  "it's",
  '-n',
  'a\\b',
  '$w',
  '{a,b}',
  '~',
  'A Bc',
  'é',
  '\t',
  'a\nb',
  'a"b',
  '1',
  '12',
  '-3',
  'a b:c',
  '  ',
  'aXbXc',
  'a,b',
  'hello world',
  'AbC',
  'ab:ab',
  '7',
];
const ifses = [' ', ':', ' :', '', '\t', 'a', ': ', ',', ' \t\n', 'X', 'b ', '\n'];
const names = ['v', 'w', 'e'];

// Words by stage: q quoting, b braces, p parameter operators, o positionals, a arrays, s splitting, i arithmetic,
// m assignments, x options.
const fragments: Record<string, string[]> = {
  q: [
    'abc',
    "'q w'",
    '"d q"',
    "$'e\\tf'",
    "$'\\x41\\101\\u00e9'",
    "$'a\\cb'",
    "$'\\x{41}z'",
    "$'\\'q'",
    '$"loc"',
    'a\\ b',
    '\\$v',
    '\\\\',
    "\\'",
    '"a\\"b"',
    '"a\\\\$v"',
    "'a\\'",
    'a\\\nb',
    '""',
    "''",
    '"$v"x',
    "'$v'",
    "$'\\0101'",
    "$'\\e'",
    "$'\\c?'",
    "$'\\U0001F600'",
    '"\\x"',
    '"a\\`b"',
    "$'\\z'",
    '-',
    '--',
    '"$"',
    '$',
    'a$',
    "$'\\n'",
  ],
  b: [
    '{a,b}',
    '{1..3}',
    '{a..c}',
    '{01..3}',
    '{1..10..3}',
    'x{a,b}y',
    '{a,{b,c}}',
    '{a}',
    '{a,}',
    '{,}',
    '{1..3}$v',
    '$v{a,b}',
    '{3..1}',
    '{-2..2}',
    '{a..e..2}',
    '{z..x}',
    '{1..2}{a,b}',
    '{"a b",c}',
    "{'x',y}",
    '{$v,w}',
    '{a,b',
    'a,b}',
    '{a..}',
    '{1..a}',
    '{a,b}"$v"',
    '\\{a,b}',
    '{a\\,b,c}',
    '{,a}',
    '{x,$e}',
    '{-01..1}',
    '{Y..b}',
    "{$'\\x41',b}",
    "{$'\\c\\x{41}',z}",
    "{a,$'\\xff'}",
    "{$'\\u00e9',b}",
  ],
  p: [
    '$v',
    '"$v"',
    '${v}',
    '"${v}"',
    '$w$v',
    'x$v',
    '${v:-d}',
    '${v-d}',
    '${e:-d f}',
    '"${e:-d f}"',
    '${v:+alt}',
    '${v+alt}',
    '${#v}',
    '${v#a}',
    '${v##*a}',
    '${v%b}',
    '${v%%:*}',
    '${v/a/X}',
    '${v//a/X}',
    '${v/#a/X}',
    '${v/%b/X}',
    '${v^}',
    '${v^^}',
    '${v,,}',
    '${v:1}',
    '${v:1:2}',
    '${v: -2}',
    '${v@Q}',
    '${v@U}',
    '${v@L}',
    '${v@u}',
    '${v@E}',
    '${v@A}',
    '${v@a}',
    '${!x}',
    '${!v*}',
    '${v:=set}',
    '${e:=new}',
    '"${v/ /_}"',
    '${v//[ab]/}',
    '${v#"a"}',
    '${v/"*"/s}',
    '${v//?/.}',
    '${w:-$v}',
    '"${e-$v}"',
    '${v:0:-1}',
    '${v~}',
    '${v~~}',
    '${#e}',
    '$e',
    '"$e"',
    '""$e',
    '$e""',
    '${v:-}',
    '${v/a}',
    '${v,}',
    '${e:+x y}',
    '${v:2:1}',
  ],
  o: [
    '$@',
    '"$@"',
    '$*',
    '"$*"',
    '$#',
    '$1',
    '"$1"',
    '${@:2}',
    '"${@:2}"',
    '"x$@y"',
    '"$@"x',
    '${#}',
    '${#1}',
    '"${@}"',
    '$2',
    '"${*:1:2}"',
    '${@: -1}',
    '"$@$@"',
    '"$*$*"',
    '${1:-d}',
    '$10',
    '${10}',
    '"${@/a/b}"',
  ],
  a: [
    '${a[@]}',
    '"${a[@]}"',
    '${a[*]}',
    '"${a[*]}"',
    '${#a[@]}',
    '${a[1]}',
    '${a[-1]}',
    '${!a[@]}',
    '"${a[@]:1}"',
    '${A[k]}',
    '"${!A[@]}"',
    '$a',
    '"$a"',
    '${a}',
    '${a[0]}',
    '${#a}',
    '"${a[@]^}"',
    '${a[@]:1:1}',
    '"${a[2]}"',
    '${A[@]}',
    '${#A[@]}',
    '"${a[@]/a/X}"',
    '${a[v]}',
    '${a[1+1]}',
  ],
  t: [
    '~',
    '~/a',
    '"~"',
    '~+',
    '~-',
    '~root',
    '~nouser',
    'a=~',
    'a=~/x',
    'a:~',
    '--opt=~',
    'x=~:~',
    '\\~',
    "'~'",
    '~""',
    '~"/a"',
    '{~,a}',
    '{a,~}',
    '$e~',
    '~$e',
    '~/$v',
    '"$\'x\'"',
    '"$"x',
    '"$\\"loc\\""',
    '$"a\\"b"',
    '~/{a,b}',
    '{~/a,b}',
    '~+/x',
    '~0',
    '~+0',
    '~-1',
    'b=a=~',
    'a=x:~/y',
    'a="$v"~',
    '~\\/x',
    '~/\\x',
    'a={~,b}',
    'a=x{:~,b}',
    'a{=~,b}',
    'a[1]=~',
    'a+=~',
    'a="x:"~',
    'a=$v:~',
    "a='q':~",
    'a=x\\:~',
    'a="$v"~',
    'a=b:c:~/d',
    'a=b=~',
    'a=~:b',
    'A_1=~',
    '1a=~',
    'a=~"x"',
    'a=~/"x"',
    'a=:~',
    'a=::~',
    'a=~+',
    'a=x:~+:~-',
  ],
  z: ['$v', '$w', '$e', '$n', '"$v"', '"$e"', '"$n"', '$r', '"$r"', '$x', '"$x"'],
  s: ['$v', '$w', '"$v"$w', '$v"$w"', "$v'q'", 'x${v}y', '$v$w', '"$v""$w"', '$e$e', '"$e"$e', '$v:$w', 'a${e}b'],
  i: [
    '$((1+2))',
    '$((v))',
    '$((16#ff))',
    '$((n++))',
    '$((n))',
    '$((2**10))',
    '$((7/2))',
    '$((1?2:3))',
    '$((n+=5))',
    '$((-7%3))',
    '$((010))',
    '$((0x10))',
    '$[1+1]',
    '"$((3*4))"',
    '$((n=4))x',
    '$((${#v}+1))',
    '$((64#_))',
  ],
};
// Stage c: `$'…'` built from random escapes.
const escapes = [
  '\\a',
  '\\b',
  '\\e',
  '\\E',
  '\\f',
  '\\n',
  '\\r',
  '\\t',
  '\\v',
  '\\\\',
  "\\'",
  '\\"',
  '\\?',
  '\\0',
  '\\07',
  '\\101',
  '\\400',
  '\\777',
  '\\1012',
  '\\x',
  '\\x4',
  '\\x41',
  '\\x4G',
  '\\xg',
  '\\x{}',
  '\\x{41}',
  '\\x{4142}',
  '\\x{',
  '\\c',
  '\\cA',
  '\\ca',
  '\\c@',
  '\\c[',
  '\\c\\\\',
  '\\c?',
  '\\c1',
  '\\c ',
  "\\c'",
  '\\u',
  '\\u4',
  '\\u41',
  '\\u0041',
  '\\U41',
  '\\U00000041',
  '\\z',
  '\\N',
  '\\\n',
  'a',
  'Z',
  ' ',
  '$',
  '"',
  '{',
  ',',
  '}',
  '\\200',
  '\\377',
  '\\xff',
  '\\x7f',
  '\\xc3\\xa9',
  '\\303\\251',
  '\\xe2\\x9c\\x93',
  '\\xc3',
  '\\xa9',
  '\\x{c3}\\x{a9}',
  '\\u7f',
  '\\U7F',
  '\\x{7f}',
  '\\cz',
  '\\c~',
  '\\cZ',
  '\\x{0041}',
  '\\0101',
  '\\08',
  '\\8',
];
const ansi = () => {
  let text = '';
  for (let k = 1 + rnd(5); k > 0; k--) text += pick(escapes);
  return `$'${text}'`;
};
const words = (stage: string[]) => {
  let word = '';
  for (let k = 1 + rnd(3); k > 0; k--) {
    const from = pick(stage);
    word += from === 'c' ? ansi() : pick(fragments[from]!);
  }
  return word;
};
const assignWords = [
  'a\\ b',
  '"$w x"',
  '$w',
  '{a,b}',
  '\'q\'"r"',
  '$((1+2))',
  '${w:-d}',
  'a"b c"',
  "$'x\\ty'",
  '$v$w',
  '"$@"',
  '$*',
  '"${a[@]}"',
  'x=y',
  '$e',
  '\\$w',
  '~',
  '~/a',
  "'q':~",
  '"x:"~',
  'a:~',
  '~+',
  '~-',
  '"~"',
  '~""',
  '\\~',
  'x\\:~',
  '~/"a b"',
  '$v:~',
  '{~,b}',
  'a{:~,b}',
  '~nouser',
  '~root',
  '~+/q',
  '~0',
  ':~:',
  '"$v"~',
];
// Statements that change a variable on the side, or seem to and don't.
const effects = [
  ': ${e:=new}',
  ': ${v:=new}',
  ': ${e=new}',
  ': $((n++))',
  '(( n++ ))',
  'let n++',
  'let "n=7"',
  ': $((n=9))',
  'printf -v v %s pv',
  'read v <<< "r1 r2"',
  'read -r v w <<< "r1 r2 r3"',
  'declare -n r=v',
  'r=viaref',
  'unset v',
  'unset -v e',
  'v=tmp :',
  'v=tmp true',
  'eval v=ev',
  'declare -i x; x=1+2',
  'x=5; x+=1',
  'declare -i x=3; x+=4',
  'export v',
  'shift',
  'f2() { v=infunc; }; f2',
  'f3() { local v=loc; }; f3',
  '( v=sub )',
  '{ v=grp; }',
  'v=pipe | true',
  'true | v=pipe',
  'true && v=and',
  'false && v=no',
  'false || v=or',
  'x=$v',
  'x="$v $w"',
  'declare x=$v',
  'readonly x=ro',
  'declare -u x=up',
  'declare -l x=LOW',
  'x=$n',
  'v=$v$v',
  'declare -r v; v=z',
  'IFS= read -r v <<< "  sp  "',
  'mapfile -t a <<< "m"',
  'for v in l1 l2; do :; done',
  'while false; do v=w; done',
  'if true; then v=if; fi',
  'case a in a) v=case;; esac',
  'x=${v:-$w}',
  'declare -a x=(1 2)',
  'v=$(printf c)',
  'v=`printf bq`',
  'n=$((n*3))',
  'printf -v x %s "$v"',
  'getopts ab x',
  'select v in; do :; done </dev/null',
  'declare -c x=cap',
  'typeset x=ty',
  'local x=nolocal',
  'export x=ex',
  'v+=app',
  'e+=app',
  'n+=1',
  'declare -i n; n+=1',
];

mkdirSync(CWD, { recursive: true });
mkdirSync(HOME, { recursive: true });
let mismatches = 0;
let skipped = 0;
let compared = 0;
let notRun = 0;
const why = new Map<string, number>();
const tally = (key: string) => why.set(key, (why.get(key) ?? 0) + 1);
const active = [...Object.keys(fragments), 'c'].filter((stage) => stages.has(stage));
if (active.length === 0) active.push('s');
for (let i = 0; i < count; i++) {
  const lines: string[] = [];
  for (const name of names) {
    if (name !== 'e' && rnd(10) === 0) continue;
    if (stages.has('m') && rnd(3) === 0)
      lines.push(`${pick(['', '', 'declare ', 'export '])}${name}${pick(['=', '=', '+='])}${pick(assignWords)}`);
    else lines.push(`${name}=${quote(pick(values))}`);
  }
  lines.push(`n=${rnd(5)}`);
  if (stages.has('a') && rnd(2) === 0) {
    const elements = Array.from({ length: rnd(4) }, () => quote(pick(values)));
    lines.push(`a=(${elements.join(' ')})`);
    if (rnd(3) === 0) lines.push(`a+=(${quote(pick(values))} ${pick(['x', '$v', '"$w"', '{p,q}'])})`);
    if (rnd(3) === 0) lines.push(`a[${rnd(5)}]=${quote(pick(values))}`);
    if (rnd(4) === 0) lines.push(`unset 'a[${rnd(3)}]'`);
    if (rnd(2) === 0) lines.push(`declare -A A=([k]=${quote(pick(values))} [j]=${quote(pick(values))})`);
  }
  if (stages.has('o') && rnd(2) === 0) {
    lines.push(`set -- ${Array.from({ length: rnd(5) }, () => quote(pick(values))).join(' ')}`);
    if (rnd(4) === 0) lines.push('shift');
  }
  if (stages.has('s') && rnd(5) === 0) lines.push(rnd(6) === 0 ? 'unset IFS' : `IFS=${quote(pick(ifses))}`);
  if (stages.has('x') && rnd(3) === 0) lines.push(pick(['set -f', 'set -u', 'shopt -s extglob', 'shopt -s nullglob', 'set +f']));
  if (stages.has('z')) {
    lines.push('x=xv');
    for (let k = 1 + rnd(3); k > 0; k--) lines.push(pick(effects));
  }
  const argv = Array.from({ length: rnd(4) + 1 }, () => words(active)).join(' ');
  const oracle = `/usr/bin/printf '%s\\0' S ${argv}`;
  if (rnd(4) === 0) {
    lines.push(
      `f() { ${stages.has('m') && rnd(2) === 0 ? `local v=${pick(assignWords)}; ` : ''}${oracle}; }`,
      `f ${pick(['', 'p', '"x y" z', '$v', '"$@"'])}`,
    );
  } else {
    lines.push(oracle);
  }
  const source = lines.join('\n');
  const analysis = analyze(source, { cwd: CWD, env: { PATH: '/usr/bin:/bin', HOME } });
  const ran = spawnSync('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', `HOME=${HOME}`, 'bash', '--noprofile', '--norc', '-c', source], {
    cwd: CWD,
    encoding: 'latin1',
  });
  if (!ran.stdout.startsWith('S\0')) {
    notRun++;
    if (process.env.NOTRUN && notRun <= 5) console.log(`--- not run\n${source}\n${ran.stderr}`);
    continue;
  }
  const real = ran.stdout.split('\0').slice(1, -1);
  if (analysis.findings.length > 0) {
    skipped++;
    for (const finding of analysis.findings) tally(`finding ${finding.kind} ${finding.message.replace(/`[^`]*`/g, '_').slice(0, 70)}`);
    continue;
  }
  const printfs = analysis.invocations.filter((inv) => inv.argv[0]?.kind === 'static' && inv.argv[0].value === '/usr/bin/printf');
  const predicted = printfs[0]?.argv.slice(3);
  if (printfs.length === 1 && predicted!.some((arg) => arg.kind === 'dynamic')) {
    skipped++;
    for (const arg of predicted!) if (arg.kind === 'dynamic') tally(`dynamic ${arg.reason}`);
    if (process.env.DYN && skipped <= 40) {
      console.log(`--- dyn
${source}
${JSON.stringify(predicted)}`);
    }
    continue;
  }
  compared++;
  const got = predicted?.map((arg) => (arg.kind === 'static' ? Buffer.from(arg.value, 'utf8').toString('latin1') : '?'));
  const same =
    printfs.length === 1 &&
    got!.length === real.length &&
    got!.every(
      (p, k) =>
        p === real[k] ||
        (/^~(\/|$)/.test(p) && real[k] === (printfs[0]!.home ?? HOME) + p.slice(1)) ||
        // A tilde prefix the analysis keeps as written, for paths to place: `~+`, `~-`, `~1`, `~user`.
        (/^~[^/]/.test(p) && real[k]!.endsWith(p.replace(/^~[^/]*/, ''))),
    );
  if (!same) {
    mismatches++;
    if (mismatches <= verbose) {
      console.log(
        `--- mismatch\n${source}\npredicted ${JSON.stringify(got ?? `${printfs.length} printfs`)}\nreal      ${JSON.stringify(real)}`,
      );
    }
  }
}
if (process.env.WHY) console.log([...why].sort((a, b) => b[1] - a[1]).slice(0, 20));
console.log(
  `${count} cases, ${notRun} where printf didn't run, ${skipped} skipped (${Math.round((100 * skipped) / Math.max(1, count - notRun))}%), ${compared} compared, ${mismatches} mismatches`,
);
if (mismatches > 0) process.exitCode = 1;
