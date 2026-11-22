// Differential sweep of shell state and dispatch against real Bash: bun test/sweeps/state.ts [count] [seed] [verbose] [stage]
// Programs are stubs on PATH (zza..zzf, zze exits 1) that log their argv; every logged run must be covered by the analysis.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { unseen } from '#src/cover.ts';
import { analyze, covers } from '#src/index.ts';

const count = Number(process.argv[2] ?? 500);
const seed0 = Number(process.argv[3] ?? 1);
let seed = seed0;
const verbose = Number(process.argv[4] ?? 12);
const stage = Number(process.argv[5] ?? 9);
const rnd = (n: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return (seed >>> 8) % n;
};
const pick = <T>(xs: T[]) => xs[rnd(xs.length)]!;
const chance = (n: number) => rnd(n) === 0;

const root = `/tmp/bgp/ss-${seed0}`;
const stubs = `${root}/stubs`;
const work = `${root}/w`;
let logFile = `${root}/log`;
const programs = ['zza', 'zzb', 'zzc', 'zzd', 'zze', 'zzf'];
mkdirSync(stubs, { recursive: true });
mkdirSync(work, { recursive: true });
for (const name of programs) {
  writeFileSync(
    `${stubs}/${name}`,
    `#!/bin/sh\ns=\${0##*/}; u=$(printf '\\037'); for a in "$@"; do s="$s$u$a"; done; printf '%s\\036' "$s" >> "$LOG"\n${name === 'zze' ? 'exit 1\n' : ''}`,
    { mode: 0o755 },
  );
}
const env = { PATH: `${stubs}:/usr/bin:/bin`, HOME: `${root}/h`, FUNCNEST: '8', LOG: logFile };

const vars = ['a', 'b', 'c'];
const funcs = ['f', 'g'];
const values = ['zza', 'zzb', "'zzc x'", 'zzd', 'zze', 'f', 'g', 'echo', '""', 'a', 'b', "'zzf -n'", 'x', '3', "'zza:zzb'", 'A', 'ZZB'];
const value = () => pick(values);
const v = () => pick(vars);
/** Constructs the analysis answers with a finding (namerefs, IFS, readonly, PATH, indirection): only with EXOTIC. */
const exotic = Boolean(process.env.EXOTIC);
const ex = <T>(xs: T[]): T[] => (exotic ? xs : []);
const fname = () => (chance(6) ? pick(['zza', 'echo', 'read', 'true', 'command', 'zzb', 'printf', 'local']) : pick(funcs));
const argWord = (): string =>
  pick([
    'x',
    '-n',
    `$${v()}`,
    `"$${v()}"`,
    `\${${v()}[1]}`,
    `"\${${v()}[@]}"`,
    '$1',
    '"$@"',
    '$#',
    `\${${v()}:-zzd}`,
    ...ex([`\${!${v()}}`]),
    `\${${v()}^^}`,
    `\${${v()},,}`,
    '$n',
  ]);
const args = () => {
  let s = '';
  for (let k = rnd(3); k > 0; k--) s += ` ${argWord()}`;
  return s;
};
const commandWord = (): string =>
  pick([
    ...programs,
    ...programs,
    `$${v()}`,
    `$${v()}`,
    `"$${v()}"`,
    ...ex([
      `\${${v()}:-zzb}`,
      `\${${v()}-zzb}`,
      `\${${v()}:+zzc}`,
      `\${${v()}#zz}`,
      `\${${v()}/b/d}`,
      `\${${v()}[0]}`,
      `\${${v()}[1]}`,
      `"\${${v()}[@]}"`,
      `\${!${v()}}`,
      '"$@"',
      `\${${v()},,}`,
      `\${${v()}^^}`,
      '$1',
      '${1:-zzd}',
    ]),
    ...funcs,
    ...funcs,
    'echo',
    'read',
    'printf',
    'true',
    `command ${pick(programs)}`,
    `command $${v()}`,
    `builtin echo`,
    `builtin $${v()}`,
    `command -p ${pick(programs)}`,
    `eval $${v()}`,
    `eval "$${v()}"`,
    `exec -a ${pick(programs)} ${pick(programs)}`,
    '$_',
    '"$_"',
    '$FUNCNAME',
    '${FUNCNAME[1]}',
    '$OPTARG',
    '$o',
    '${@:2}',
    '$2',
    `command -v ${pick(programs)} >/dev/null && ${pick(programs)}`,
  ]);
const simple = () => {
  let prefix = '';
  if (chance(5)) prefix = `${v()}=${value()} `;
  return `${prefix}${commandWord()}${args()}`;
};
const declFlags = ['-g', '-i', '-l', '-u', '-x', '-a', '-A', '-gx', '-ia', '-p', '+x', '-gl', '-c', '+i', ...ex(['-r', '-n', '+n', '-gn'])];
const condition = (): string =>
  pick([
    () => simple(),
    () => `[[ $${v()} == ${pick(['zza', 'zz*', '""', 'f', 'zzc x', '"zzc x"'])} ]]`,
    () => `[ "$${v()}" = ${pick(['zza', 'zzb', 'f'])} ]`,
    () => `[[ -v ${v()} ]]`,
    () => `[[ -n $${v()} ]]`,
    () => `(( ${v()} ${pick(['>', '<', '=='])} ${rnd(5)} ))`,
    () => `declare -F ${fname()} >/dev/null`,
    () => `type ${pick([...funcs, ...programs])} >/dev/null 2>&1`,
    () => `! ${condition()}`,
    () => pick(['true', 'false', ':', 'zze', 'zza']),
    () => `${condition()} ${pick(['&&', '||'])} ${condition()}`,
  ])();
const statement = (depth: number, inFunction: boolean, inLoop: boolean): string => {
  const block = (fn = inFunction, loop = inLoop) => {
    const list: string[] = [];
    for (let k = 1 + rnd(3); k > 0; k--) list.push(statement(depth + 1, fn, loop));
    return list.join('\n');
  };
  const leaf = [
    () => simple(),
    () => simple(),
    () => simple(),
    () => `${v()}=${value()}`,
    () => `${v()}=${value()}`,
    () => `${v()}+=${pick(['x', "' -n'", 'zza', '1', '"(zzb)"'])}`,
    ...ex([() => `${v()}=(${value()} ${value()})`, () => `${v()}[${rnd(3)}]=${value()}`]),
    () => `${v()}=${value()}`,
    () => `${v()}=$${v()}`,
    () => `${v()}=\${${v()}:-${value()}}`,
    () => `: \${${v()}:=${value()}}`,
    () =>
      `${pick(['declare', 'typeset', 'local', 'declare', 'export', 'local', ...ex(['readonly'])])} ${pick(declFlags)} ${v()}${chance(3) ? '' : `=${value()}`}`,
    () => `${pick(['declare', 'local', 'local', 'typeset'])} ${v()}${chance(2) ? '' : `=${value()}`}`,
    ...ex([() => `declare -n ${v()}=${pick([...vars, 'a[1]', 'b[0]', 'x'])}`, () => `readonly ${v()}`]),
    () => `${pick(['unset', 'unset -v', 'unset -f', ...ex(['unset -n'])])} ${pick([...vars, ...funcs])}`,
    () => `export ${v()}${chance(2) ? '' : `=${value()}`}`,
    () => `read ${pick(['', '-r ', '-a '])}${v()} ${v()} <<< ${pick(["'zza zzb'", "'zzc x y'", '"$a"', "'f g'"])}`,
    ...ex([() => `IFS=: read ${v()} ${v()} <<< ${pick(["'zza:zzb x'", "'zzc:-n'"])}`]),
    () => `mapfile -t ${v()} <<< $'${pick(['zza', 'zzb', 'f'])}\\n${pick(['zza', 'zzd', 'g'])}'`,
    () => `printf -v ${v()} %s ${value()}`,
    () => `printf -v '${v()}[1]' %s ${value()}`,
    () => `set -- ${value()} ${value()}`,
    () => pick(['shift', 'shift 2', 'shift 5', 'set --', `set -- "$@" ${value()}`, `set -- ${value()} "$@"`]),
    () => `echo ${pick(['zza', 'zzb', 'f'])} | read ${v()}`,
    () => `enable ${pick(['-n ', ''])}${pick(['echo', 'read', 'printf', 'true'])}`,
    () => `hash -p ${stubs}/${pick(programs)} ${pick([...programs, 'zzq'])}`,
    () => pick(['hash -r', `hash -d ${pick(programs)}`]),
    ...ex([() => pick([`PATH=/usr/bin:/bin`, `PATH=${stubs}:/usr/bin:/bin`]), () => `IFS=${pick([':', '""', "' '", 'x'])}`]),
    () => `trap ${pick(["'zza t'", "'$a t'", "'f'", `"$${v()}"`])} ${pick(['EXIT', 'ERR', 'RETURN', 'DEBUG'])}`,
    () => `trap - ${pick(['EXIT', 'ERR', 'RETURN', 'DEBUG'])}`,
    () =>
      pick([
        'set -e',
        'set +e',
        'shopt -s lastpipe',
        'set -o posix',
        'shopt -s localvar_inherit',
        'shopt -s localvar_unset',
        'set -u',
        'set -f',
        'set -a',
      ]),
    () => `(( ${v()} ${pick(['+=', '=', '*='])} ${rnd(3)} ))`,
    () => `let ${v()}=${rnd(4)}`,
    () => (inFunction ? pick(['return', 'return 1']) : pick(['exit', 'return', 'false'])),
    () => (inLoop ? pick(['break', 'continue', 'break 2', 'continue 2']) : 'true'),
    () => `getopts ab: ${v()}`,
    () => pick(['set -T', `declare -ft ${pick(funcs)}`, 'shopt -s extdebug', 'local -', 'shopt -u expand_aliases', 'set +o posix']),
    () => `( ${pick(['exec', 'command exec', 'builtin exec', 'exec -c', 'exec -l', 'exec --', 'command -- exec'])} ${simple()} )`,
    () =>
      `${pick(['builtin eval', 'command eval', 'eval --', '\\eval', 'builtin command', 'command builtin', 'command command', 'builtin builtin'])} ${pick(["'$a x'", '"$b"', 'zza', 'echo', '$c', 'f'])}`,
    () => `coproc ${pick(['C', 'D'])} { ${simple()}; } >/dev/null\nwait`,
    () => `${v()}=${value()} ${pick([':', 'true', 'export', 'set --', 'shift 0', 'unset q', 'command :', 'readonly', 'eval :', 'return'])}`,
    () => pick(['return', 'exit 0', '(exit)', 'false']),
  ];
  if (depth >= 3) return pick(leaf)();
  const compound = [
    () => `${fname()}() {\n${block(true)}\n}`,
    () => `function ${fname()} {\n${block(true)}\n}`,
    () => `${fname()}() {\n${block(true)}\n}\n${fname()}${args()}`,
    () => `if ${condition()}; then\n${block()}\n${chance(2) ? `else\n${block()}\n` : ''}fi`,
    () =>
      `case ${pick(['$a', '"$b"', 'zza', '$1'])} in\n${pick(['zza', 'zz*', 'f|g', "'zzc x'"])}) ${block()} ${pick([';;', ';&', ';;&'])}\n*) ${block()} ;;\nesac`,
    () => `for ${v()} in ${value()} ${value()}${chance(2) ? ` ${value()}` : ''}; do\n${block(inFunction, true)}\ndone`,
    () => `while (( n++ < ${2 + rnd(3)} )); do\n${block(inFunction, true)}\ndone`,
    () => `until (( n++ >= ${2 + rnd(3)} )); do\n${block(inFunction, true)}\ndone`,
    () => `(\n${block()}\n)`,
    () => `{\n${block()}\n}`,
    () => `${simple()} | ${pick([simple(), `read ${v()}`, `while read ${v()}; do ${simple()}; done`])}`,
    () => `: "$(\n${block()}\n)"`,
    () => `{\n${block()}\n} &\nwait`,
    () => `coproc { ${block()}\n} >/dev/null\nwait`,
    () => `${simple()} ${pick(['&&', '||'])} ${simple()}`,
    () => `! ${simple()}`,
    () =>
      `eval $'${block()
        .replace(/[\\']/g, (ch) => `\\${ch}`)
        .replace(/\n/g, '\\n')}'`,
    () => `${v()}=${value()} eval ${pick(["'$a'", "'$b x'", "'$c'"])}`,
    () => `${v()}=${value()} ${pick(funcs)}`,
    () => `set -- ${value()} -b ${value()}\nwhile getopts ab: o; do\n${block(inFunction, true)}\ndone`,
    () => `${pick(funcs)}${args()}`,
  ];
  return chance(3) ? pick(compound)() : pick(leaf)();
};

let mismatches = 0;
let skipped = 0;
let syntax = 0;
let runs = 0;
let compared = 0;
const byKind = new Map<string, number>();
const why = new Map<string, number>();
let excused = 0;
let shown = 0;
for (let i = 0; i < count; i++) {
  const list = ['n=0', ...vars.filter(() => !exotic || !chance(4)).map((name) => `${name}=${value()}`)];
  if (process.env.SCOPE) {
    const scoped = () => {
      const body: string[] = [];
      for (let k = 1 + rnd(5); k > 0; k--) {
        body.push(
          pick([
            () => `local ${v()}${chance(2) ? '' : `=${value()}`}`,
            () => `local ${pick(declFlags)} ${v()}${chance(2) ? '' : `=${value()}`}`,
            () => `declare ${pick(['', '-g ', '-gx ', '-x ', '-l ', '-u '])}${v()}=${value()}`,
            () => `unset ${pick(['', '-v '])}${v()}`,
            () => `${v()}=${value()}`,
            () => `${v()}=${value()} ${pick(['f', 'g', 'h', ':', 'eval :', 'export'])}`,
            () => pick(['f', 'g', 'h', 'f x', 'g "$@"']),
            () => `$${v()} ${argWord()}`,
            () => `"$${v()}"`,
            () => pick(['return', 'return 1', 'true', 'local -', 'set -e', 'set +e', 'zze || return', `[[ $${v()} == zz* ]] || return`]),
            () => `trap ${pick(["'$a r'", "'zza r'", "'g'"])} ${pick(['RETURN', 'EXIT', 'ERR'])}`,
            () => `( ${v()}=${value()}; $${v()} )`,
            () => `${pick(['f', 'g', 'h'])} | read ${v()}`,
            () => `: "$(${pick(['f', 'g', 'h'])})"`,
            () => pick(['shopt -s localvar_inherit', 'shopt -s localvar_unset', 'shopt -u localvar_inherit', 'set -o posix']),
            () => `${pick(['f', 'g', 'h'])}() { ${simple()}; }`,
            () => `unset -f ${pick(['f', 'g', 'h'])}`,
          ])(),
        );
      }
      return body.join('\n');
    };
    for (const fn of ['f', 'g', 'h']) list.push(`${fn}() {\n${scoped()}\n}`);
    for (let k = 1 + rnd(4); k > 0; k--)
      list.push(pick([() => pick(['f', 'g', 'h']), () => `$${v()}`, () => scoped(), () => `${v()}=${value()}`])());
  } else {
    for (let k = 2 + rnd(6); k > 0; k--) list.push(statement(stage > 1 ? 0 : 3, false, false));
  }
  for (let k = 1 + rnd(3); k > 0; k--) list.push(pick([`$${v()}${args()}`, `${pick(funcs)}${args()}`, simple()]));
  const source = `${list.join('\n')}\n`;
  logFile = `${root}/log${i}`;
  env.LOG = logFile;
  rmSync(logFile, { force: true });
  const ran = spawnSync(
    '/usr/bin/env',
    ['-i', ...Object.entries(env).map(([k, x]) => `${k}=${x}`), 'bash', '--noprofile', '--norc', '-c', source],
    {
      cwd: work,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  if (process.env.DEBUG) console.log(source, ran.status, ran.error, ran.stderr);
  if (/syntax error/.test(ran.stderr ?? '')) {
    syntax++;
    continue;
  }
  let text = '';
  try {
    text = readFileSync(logFile, 'utf8');
  } catch {}
  const real = text
    .split('\x1e')
    .filter(Boolean)
    .map((entry) => entry.split('\x1f'));
  const analysis = analyze(source, { cwd: work, env });
  const hidden = analysis.findings;
  rmSync(logFile, { force: true });
  if (hidden.length > 0) {
    for (const finding of hidden) {
      const key = finding.message.replace(/`[^`]*`/g, '_');
      why.set(key, (why.get(key) ?? 0) + 1);
    }
    skipped++;
    if (process.env.SHOW && hidden.some((f) => f.message.includes(process.env.SHOW!)) && shown++ < 6)
      console.log(`--- skipped #${i}\n${source}${hidden.map((f) => f.message).join('\n')}`);
    for (const kind of new Set(hidden.map((finding) => finding.kind))) byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
    if (!hidden.some((finding) => unseen.has(finding.kind)) && real.some((argv) => !covers(analysis, argv))) {
      excused++;
      if (process.env.EXCUSED) console.log(`--- excused #${i}\n${source}findings ${JSON.stringify(hidden.map((f) => f.message))}`);
    }
    continue;
  }
  compared++;
  runs += real.length;
  const missed = real.filter((argv) => !covers(analysis, argv));
  if (missed.length > 0) {
    mismatches++;
    if (mismatches <= verbose) {
      const predicted = analysis.invocations
        .filter((inv) => inv.kind === 'external')
        .map((inv) => [inv.program ?? '?', ...inv.argv.slice(1).map((arg) => (arg.kind === 'static' ? arg.value : '?'))].join(' '));
      console.log(
        `--- mismatch #${i}\n${source}uncovered ${JSON.stringify(missed.map((m) => m.join(' ')))}\npredicted ${JSON.stringify(predicted)}\nfindings  ${JSON.stringify(analysis.findings.map((f) => f.kind))}`,
      );
    }
  }
}
if (process.env.WHY) console.log([...why].sort((a, b) => b[1] - a[1]).slice(0, 20));
const kinds = [...byKind].map(([kind, n]) => `${kind} ${n}`).join(', ');
console.log(
  `seed ${seed0}: ${count} cases, ${syntax} syntax errors, ${skipped} skipped for findings (${kinds}; ${excused} of them uncovered but for a finding that doesn't hide code), ${compared} compared with ${runs} stub runs, ${mismatches} uncovered`,
);
if (mismatches > 0) process.exitCode = 1;
