import type { Analysis, Arg, FindingKind, Invocation } from './types.ts';

/** Findings that leave code unseen, such as a script only known at run time: any process is accounted for. */
export const unseen = new Set<FindingKind>([
  'parse-error',
  'too-deep',
  'unknown-syntax',
  'dynamic-script',
  // An arithmetic value only known at run time may hold a subscript, which Bash expands.
  'dynamic-arithmetic',
  'exec-config',
  'dynamic-command',
  'unknown-alias',
]);
const shells = new Set(['bash', 'sh', 'dash']);

/** The wrappers an invocation runs under, outermost first, without the shells between them. */
export function wrappers(invocation: Invocation): string[] {
  return invocation.via.filter((program) => !shells.has(program));
}

/**
 * The invocations that predict a process a run of the analysed script starts: `argv` is the program's file name, then
 * the arguments after the first, and `via` the wrappers it runs under, outermost first, shells left out (`['xargs']`
 * for what `xargs` starts). Predicting means the same program, with each static argument equal and each dynamic one
 * standing for the words it may become.
 */
export function predicting(analysis: Analysis, argv: string[], via: string[] = []): Invocation[] {
  return analysis.invocations.filter(
    (invocation) =>
      invocation.kind === 'external' && sameList(wrappers(invocation), via) && predicts(invocation, argv, invocation.unplaced === true),
  );
}

/**
 * Whether the analysis accounts for a process a run of its script starts (promise S1): an invocation predicts it, or a
 * finding says the analysis couldn't see the code that started it. `argv` and `via` are as for `predicting`.
 */
export function covers(analysis: Analysis, argv: string[], via: string[] = []): boolean {
  return analysis.findings.some((finding) => unseen.has(finding.kind)) || predicting(analysis, argv, via).length > 0;
}

/**
 * Whether the invocation predicts this run: the program, then each argument where it stands. A dynamic word that may
 * split stands for any number of words, one that may not for exactly one word that starts with its static prefix.
 */
function predicts(invocation: Invocation, argv: string[], anyProgram: boolean): boolean {
  const [first, ...rest] = invocation.argv;
  const head: Arg =
    invocation.program === null
      ? first!
      : anyProgram
        ? { kind: 'dynamic', text: '', reason: 'placeholder', split: false, prefix: '' }
        : { kind: 'static', value: invocation.program };
  return matches([head, ...rest], argv, invocation.open, invocation.home);
}

/**
 * Whether a static word predicts `word`: the same text, or for one starting with a tilde (`~`, `~/x`), what Bash expands
 * it to, under `home`, or any home when that isn't known.
 */
function same(value: string, word: string, home: string | undefined): boolean {
  if (value === word) return true;
  if (!value.startsWith('~')) return false;
  // `~+`, `~-` and `~user` are a directory only known at run time, when Bash expands them at all.
  const slash = value.indexOf('/');
  const rest = slash === -1 ? '' : value.slice(slash);
  const named = slash === -1 ? value.length > 1 : slash > 1;
  return home === undefined || named ? word.startsWith('/') && word.endsWith(rest) : word === `${home}${rest}`;
}

/** The positions in `words` each prefix of the pattern may reach, a step at a time: no backtracking over split words. */
function matches(pattern: Arg[], words: string[], open: boolean, home?: string): boolean {
  let reached = Array.from({ length: words.length + 1 }, () => false);
  reached[0] = true;
  for (const arg of pattern) {
    const next = Array.from({ length: words.length + 1 }, () => false);
    if (arg.kind === 'dynamic' && arg.split) {
      const first = reached.indexOf(true);
      if (first !== -1) next.fill(true, first);
    } else {
      for (const [i, word] of words.entries())
        if (reached[i] && (arg.kind === 'static' ? same(arg.value, word, home) : word.startsWith(arg.prefix))) next[i + 1] = true;
    }
    reached = next;
  }
  return open ? reached.includes(true) : reached[words.length]!;
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}
