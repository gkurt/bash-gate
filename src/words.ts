import { parse, type AnsiCQuotedPart, type DoubleQuotedChild, type Word, type WordPart } from 'unbash';
import type { Arg, DynamicReason } from './types.ts';

/** A variable as the analysis knows it: its value, or only that it has one at run time. */
/**
 * A variable's value. A dynamic one may be `numeric` (an integer), or `files`: one of the files a static glob matched,
 * none of them a secret's (`for f in src/*.ts`).
 */
export type Value = { kind: 'static'; value: string } | { kind: 'dynamic'; numeric?: boolean; files?: boolean };

/** Looks variables up; `undefined` for one never assigned. */
export type Lookup = (name: string) => Value | undefined;

/**
 * A piece of a word: text, or a value only the run knows. `split` marks unquoted expansions, which field splitting cuts.
 * A text's `pattern` is its unquoted text as pathname expansion sees it, an escaped character as NUL; a glob's is the
 * pattern it matches with, when that's known.
 */
type Segment =
  | { kind: 'text'; value: string; split: boolean; pattern?: string }
  | { kind: 'dynamic'; reason: DynamicReason; split: boolean; pattern?: string };

/** One word as brace expansion leaves it. Brace expansion is what makes one word several. */
type Alternative = Segment[];

/** The most words a brace expansion may make before the word counts as dynamic. */
const maxAlternatives = 256;

/** Special parameters and positionals: `$1`, `$@`, `$?`… */
const special = /^(?:[0-9]+|[@*#?$!_-])$/;

/**
 * The arguments a word becomes, in order: brace expansion, then parameter expansion, then field splitting of
 * unquoted expansions. A word with any dynamic part is one dynamic argument; a static word may be none or several.
 */
export function resolveWord(word: Word, lookup: Lookup): Arg[] {
  if (bracesDisagree(word)) return [dynamicArg(word.text, 'variable', true, '')];
  const texts = word.parts && braceTexts(word.text, word.parts);
  if (texts) {
    if (texts.length === 0 || texts.length > maxAlternatives) return [dynamicArg(word.text, 'variable', true, '')];
    const args: Arg[] = [];
    for (const text of texts) {
      if (text === '') continue;
      const next = parseWord(text);
      if (!next) return [dynamicArg(word.text, 'variable', true, '')];
      args.push(...resolveWord(next, lookup));
      if (args.length > maxAlternatives) return [dynamicArg(word.text, 'variable', true, '')];
    }
    return args;
  }
  const alternatives = word.parts
    ? resolveParts(word.parts, lookup, false)
    : [[{ kind: 'text', value: word.value, split: false } as Segment]];
  if (!alternatives) return [dynamicArg(word.text, 'variable', true, '')];
  return alternatives.flatMap((alternative) => toArgs(alternative, word.text, whole(word.parts ?? [])));
}

/**
 * Whether Bash keeps a word from splitting: a `$` that starts no expansion does, unless an unquoted expansion comes after
 * it. `$x-$` and `$x$/"$x"` are one word whatever `$x` holds; `$x$/$x` splits.
 */
function whole(parts: readonly WordPart[]): boolean {
  const last = parts.findLastIndex((part) => part.type === 'Literal' && part.text.replaceAll(/\\[\s\S]/g, '').includes('$'));
  const expansions = new Set(['SimpleExpansion', 'ParameterExpansion', 'CommandExpansion', 'ArithmeticExpansion']);
  return last !== -1 && !parts.slice(last + 1).some((part) => expansions.has(part.type));
}

/** The value an assignment stores: no brace expansion, globbing or splitting. */
export function resolveValue(word: Word, lookup: Lookup): Value {
  if (!word.parts) return { kind: 'static', value: word.value };
  if (word.parts.length === 1 && word.parts[0]?.type === 'ArithmeticExpansion') return { kind: 'dynamic', numeric: true };
  const value = valueText(word.parts, lookup);
  return value === undefined ? { kind: 'dynamic' } : { kind: 'static', value };
}

/**
 * What parts stand for with no brace expansion, globbing or splitting, or `undefined` when the run decides. Quotes
 * inside a glob or braces are still removed: `x=a['q']` stores `a[q]`.
 */
function valueText(parts: readonly WordPart[], lookup: Lookup): string | undefined {
  let value = '';
  for (const part of joinNames(parts)) {
    if (part.type === 'Glob' || part.type === 'ExtendedGlob') {
      const open = part.type === 'Glob' ? 1 : 2;
      if (!part.parts) {
        value += part.text;
      } else {
        if (part.parts.map((child) => child.text).join('') !== part.text.slice(open, -1)) return undefined;
        const inner = valueText(part.parts, lookup);
        if (inner === undefined) return undefined;
        value += part.text.slice(0, open) + inner + part.text.slice(-1);
      }
      continue;
    }
    if (part.type === 'BraceExpansion') {
      if (/['"\\$`]/.test(part.text)) return undefined;
      value += part.text;
      continue;
    }
    const alternatives = resolveParts([part], lookup, false);
    const only = alternatives?.length === 1 ? alternatives[0] : undefined;
    if (!only) return undefined;
    for (const segment of only) {
      if (segment.kind === 'dynamic') return undefined;
      value += segment.value;
    }
  }
  return value;
}

/**
 * What `text` stands for as one word expanded with no splitting or globbing, as an assignment's value is: `undefined`
 * when the run decides, `null` when it isn't one word.
 */
export function expandText(text: string, lookup: Lookup): string | undefined | null {
  const word = parseWord(text);
  if (!word) return null;
  const value = resolveValue(word, lookup);
  return value.kind === 'static' ? value.value : undefined;
}

/** The arguments a string of shell words becomes (`env -S`'s value), or `undefined` when it isn't plain words. */
export function resolveWords(text: string, lookup: Lookup): Arg[] | undefined {
  const script = parse(`: ${text}`);
  const command = script.commands[0]?.command;
  if ((script.errors?.length ?? 0) > 0 || script.commands.length !== 1 || command?.type !== 'Command' || command.redirects.length > 0)
    return undefined;
  return command.suffix.flatMap((item) => {
    if (item.type === 'Word') return resolveWord(item, lookup);
    return item.type === 'Assignment' ? [dynamicArg(item.text, 'variable', false, '')] : [];
  });
}

/** Arguments joined by spaces, as `eval` joins them; `undefined` when any is dynamic. */
export function joinStatic(args: Arg[]): string | undefined {
  const values: string[] = [];
  for (const arg of args) {
    if (arg.kind === 'dynamic') return undefined;
    values.push(arg.value);
  }
  return values.join(' ');
}

/**
 * `text` with each `$'…'` in it replaced by what it stands for, as Bash reads arithmetic before expanding it again:
 * `$(( $'\x24(ls)' ))` runs `ls`. One that can't be read is left as it is.
 */
export function decodeAnsiC(text: string): string {
  return text.replaceAll(/\$'(?:\\[\s\S]|[^'\\])*'/g, (quoted) => {
    const [part] = parseWord(quoted)?.parts ?? [];
    return part?.type === 'AnsiCQuoted' ? ansiC(part) : quoted;
  });
}

export function dynamicArg(text: string, reason: DynamicReason, split: boolean, prefix: string, pattern?: string): Arg {
  return { kind: 'dynamic', text, reason, split, prefix, ...(pattern === undefined ? {} : { pattern }) };
}

/**
 * `parts` with a variable's name joined across a line continuation, which is gone before Bash reads the word: `$z\`, a
 * newline and `x` is `$zx`. The parser ends the name at the backslash.
 */
function joinNames(parts: readonly WordPart[]): WordPart[];
function joinNames(parts: readonly (WordPart | DoubleQuotedChild)[]): (WordPart | DoubleQuotedChild)[];
function joinNames(parts: readonly (WordPart | DoubleQuotedChild)[]): (WordPart | DoubleQuotedChild)[] {
  const joined = [...parts];
  for (let i = 0; i + 1 < joined.length; i++) {
    const [name, next] = [joined[i]!, joined[i + 1]!];
    if (name.type !== 'SimpleExpansion' || !/^\$[A-Za-z_]\w*$/.test(name.text)) continue;
    if (next.type !== 'Literal' || !next.text.startsWith('\\\n')) continue;
    const more = /^\w*/.exec(next.value)![0];
    if (!more) continue;
    joined[i] = { ...name, text: name.text + more };
    const rest = next.value.slice(more.length);
    // Nothing left is no text at all: `$z\` and a newline then `x`, with `zx` empty, is no word.
    if (rest) joined[i + 1] = { ...next, text: rest, value: rest };
    else joined.splice(i + 1, 1);
  }
  return joined;
}

function resolveParts(parts: readonly WordPart[], lookup: Lookup, quoted: boolean): Alternative[] | undefined {
  let alternatives: Alternative[] = [[]];
  for (const part of joinNames(parts)) {
    const next = resolvePart(part, lookup, quoted);
    if (!next) return undefined;
    if (next.length === 1) {
      for (const alternative of alternatives) alternative.push(...next[0]!);
      continue;
    }
    if (alternatives.length * next.length > maxAlternatives) return undefined;
    alternatives = alternatives.flatMap((alternative) => next.map((tail) => [...alternative, ...tail]));
  }
  return alternatives;
}

function resolvePart(part: WordPart | DoubleQuotedChild, lookup: Lookup, quoted: boolean): Alternative[] | undefined {
  switch (part.type) {
    case 'Literal':
      return [[{ kind: 'text', value: part.value, split: false, ...(quoted ? {} : { pattern: unescaped(part.text) }) }]];
    case 'SingleQuoted':
      return [[{ kind: 'text', value: part.value, split: false }]];
    case 'AnsiCQuoted': {
      // Bytes that aren't UTF-8 (`\xff`, `\377`) Bash passes as they are, where a string holds U+FFFD for each.
      const value = ansiC(part);
      if (undecodable(part) || value.includes('�')) return [[{ kind: 'dynamic', reason: 'variable', split: false }]];
      return [[{ kind: 'text', value, split: false }]];
    }
    case 'DoubleQuoted':
    case 'LocaleString': {
      const segments: Segment[] = [{ kind: 'text', value: '', split: false }];
      for (const child of joinNames(part.parts)) {
        const resolved = resolvePart(child, lookup, true);
        if (resolved?.length !== 1) return undefined;
        segments.push(...resolved[0]!);
      }
      return [segments];
    }
    case 'SimpleExpansion':
      return [[expand(part.text.slice(1), lookup, quoted)]];
    case 'ParameterExpansion': {
      // `"$@"` and `"${a[@]}"` are as many words as there are elements, quoted or not, and so may be what names them
      // (`"${!prefix@}"`, `"${!r}"` with `r='a[@]'`) or what an operator puts in their place (`"${u:-${a[@]}}"`).
      const many = part.parameter === '@' || part.index?.value === '@' || part.prefix === '!' || part.text.includes('@');
      if (part.prefix || part.index || part.operation) return [[{ kind: 'dynamic', reason: 'variable', split: !quoted || many }]];
      return [[expand(part.parameter, lookup, quoted)]];
    }
    case 'CommandExpansion':
    case 'ProcessSubstitution':
      return [[{ kind: 'dynamic', reason: 'substitution', split: !quoted }]];
    case 'ArithmeticExpansion':
      return [[{ kind: 'dynamic', reason: 'arithmetic', split: !quoted }]];
    case 'Glob':
    case 'ExtendedGlob':
      return [[{ kind: 'dynamic', reason: 'glob', split: true, pattern: part.text }]];
    case 'BraceExpansion':
      return expandBraces(part.text, lookup);
    default:
      // A part this version doesn't know (a newer parser): its value can't be known. Substitutions inside it are
      // still found, by the generic walk in the analysis.
      part satisfies never;
      return [[{ kind: 'dynamic', reason: 'substitution', split: true }]];
  }
}

function expand(name: string, lookup: Lookup, quoted: boolean): Segment {
  const value = special.test(name) ? undefined : lookup(name);
  if (value?.kind === 'static') return { kind: 'text', value: value.value, split: !quoted };
  // A file a static glob matched, none a secret's.
  if (value?.files) return { kind: 'dynamic', reason: 'glob', split: !quoted, pattern: '*' };
  return { kind: 'dynamic', reason: special.test(name) ? 'positional' : 'variable', split: !quoted || name === '@' };
}

/**
 * `{a,b}` and `{1..3}` as Bash expands them. Each alternative is parsed as a word of its own, so quotes, nested braces
 * and expansions inside it resolve as they would anywhere. A brace with one alternative and no sequence stays as text.
 */
function expandBraces(text: string, lookup: Lookup): Alternative[] | undefined {
  const inner = text.slice(1, -1);
  const items = splitTopLevel(inner);
  if (items.length < 2) {
    const sequence = expandSequence(inner);
    if (sequence === null) return undefined;
    // No list and no sequence (`{$x..}`): Bash leaves the braces as text but expands, unquotes and splits what's
    // between them, which only a plain word can be known without.
    if (!sequence) return /['"\\$`]/.test(text) ? undefined : [[{ kind: 'text', value: text, split: false, pattern: text }]];
    return sequence.map((value) => [{ kind: 'text', value, split: false }]);
  }
  const result: Alternative[] = [];
  for (const item of items) {
    if (item === '') {
      result.push([]);
      continue;
    }
    const word = parseWord(item);
    if (!word || bracesDisagree(word)) return undefined;
    const alternatives = word.parts
      ? resolveParts(word.parts, lookup, false)
      : [[{ kind: 'text', value: word.value, split: false, pattern: unescaped(item) } as Segment]];
    if (!alternatives) return undefined;
    result.push(...alternatives);
    if (result.length > maxAlternatives) return undefined;
  }
  return result;
}

/**
 * The words a word's first brace expansion makes, as text, when it has expansions: Bash expands braces before them, so
 * a name may run into a brace (`$x{a,b}` is `$xa $xb`) or out of one (`{$,}s` is `$s s`). Each is read again.
 * `undefined` when there are none, and braces can expand on parts.
 */
function braceTexts(text: string, parts: readonly WordPart[]): string[] | undefined {
  if (!/[$`]/.test(text)) return undefined;
  const at = parts.findIndex((part) => part.type === 'BraceExpansion' && braceItems(part.text) !== undefined);
  if (at === -1) return undefined;
  // Text rebuilt from the parts must be the word's, or the words read again aren't its.
  if (parts.map((part) => part.text).join('') !== text) return [];
  const before = parts
    .slice(0, at)
    .map((part) => part.text)
    .join('');
  const after = parts
    .slice(at + 1)
    .map((part) => part.text)
    .join('');
  // A `$` that brace expansion puts before a quote starts no `$'…'` or `$"…"`: those were read before it (`{$,}'s'` is
  // `$s s`). One that ends `$$`, the shell's PID, isn't one.
  const join = (left: string, right: string) =>
    loneDollar(left) && /^['"]/.test(right) ? `${left.slice(0, -1)}\\$${right}` : left + right;
  return braceItems(parts[at]!.text)!.map((item) => join(join(before, item), after));
}

/** Whether text ends in a `$` that's alone: not escaped, and not the second of `$$`. */
function loneDollar(text: string): boolean {
  const dollars = /\$*$/.exec(text)![0].length;
  const backslashes = /\\*$/.exec(text.slice(0, text.length - dollars))![0].length;
  // An escaped first `$` is text, and the rest pair up from there.
  return (dollars - (backslashes % 2)) % 2 === 1;
}

/**
 * Whether Bash expands other braces in `word` than the parser found: `{a}s,d}` is `a}s d` to Bash, as a `}` only closes
 * a brace once a `,` has been seen, but text to the parser. Neither reading can be trusted then.
 */
export function bracesDisagree(word: Word): boolean {
  if (!word.text.includes('{')) return false;
  const found: string[] = [];
  let offset = 0;
  for (const part of word.parts ?? []) {
    if (part.type === 'BraceExpansion' && braceItems(part.text)) found.push(`${offset}:${offset + part.text.length}`);
    offset += part.text.length;
  }
  if (word.parts && offset !== word.text.length) return true;
  return bashBraces(word.text).join() !== found.join();
}

/**
 * Where the `[` that starts `text` closes, as Bash reads an array literal's subscript: brackets nest, and quotes and
 * expansions are skipped. -1 when it doesn't close in `text`.
 */
export function subscriptEnd(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length;) {
    const skipped = skip(text, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (text[i] === '[') depth++;
    else if (text[i] === ']' && --depth === 0) return i;
    i++;
  }
  return -1;
}

/** Whether Bash expands braces in a word's `text`. */
export function expandsBraces(text: string): boolean {
  return text.includes('{') && bashBraces(text).length > 0;
}

/**
 * The braces Bash expands in `text`, at the top level, as `start:end`. A `{` opens one, quotes and expansions aside, and
 * the first `}` at its level closes it once a `,` or a `..` (not just before the `}`) has been seen. With none, or when
 * what's between is no list or sequence, the `{` is text, and the next one is tried.
 */
function bashBraces(text: string): string[] {
  const spans: string[] = [];
  let i = 0;
  while (i < text.length) {
    const skipped = skip(text, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (text[i] !== '{') {
      i++;
      continue;
    }
    const close = closing(text, i);
    if (close === -1 || !braceItems(text.slice(i, close + 1))) {
      i++;
      continue;
    }
    spans.push(`${i}:${close + 1}`);
    i = close + 1;
  }
  return spans;
}

/** Where Bash closes the brace opened at `open`, or -1. */
function closing(text: string, open: number): number {
  let level = 0;
  let separated = false;
  for (let i = open + 1; i < text.length;) {
    const skipped = skip(text, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    const c = text[i];
    if (c === '{') level++;
    else if (c === '}' && level > 0) level--;
    else if (c === '}' && separated) return i;
    else if (level === 0 && (c === ',' || (text.startsWith('..', i) && text[i + 2] !== '}'))) separated = true;
    i++;
  }
  return -1;
}

/** Where the quoted text, escape or expansion at `i` ends, or `i` when there's none there. */
function skip(text: string, i: number): number {
  const c = text[i];
  const next = text[i + 1];
  if (c === '\\') return i + 2;
  if (c === "'") return until(text, i + 1, "'", false);
  if (c === '"' || c === '`') return until(text, i + 1, c, true);
  if (c !== '$') return i;
  if (next === "'") return until(text, i + 2, "'", true);
  if (next === '"') return until(text, i + 2, '"', true);
  if (next !== '(' && next !== '{') return i;
  const [opener, closer] = next === '(' ? ['(', ')'] : ['{', '}'];
  let depth = 0;
  for (let j = i + 1; j < text.length;) {
    const skipped = skip(text, j);
    if (skipped !== j) {
      j = skipped;
      continue;
    }
    if (text[j] === opener) depth++;
    else if (text[j] === closer && --depth === 0) return j + 1;
    j++;
  }
  return text.length;
}

/** Just past the first `quote` from `from`, skipping backslash escapes when `escapes`. */
function until(text: string, from: number, quote: string, escapes: boolean): number {
  for (let j = from; j < text.length; j++) {
    if (escapes && text[j] === '\\') j++;
    else if (text[j] === quote) return j + 1;
  }
  return text.length;
}

/**
 * What a brace expansion's alternatives are as text, or `undefined` for braces that stay text. A sequence's letters and
 * digits may run into a name (`$x{1..2}` is `$x1 $x2`); Bash quotes anything else it makes.
 */
function braceItems(text: string): string[] | undefined {
  const inner = text.slice(1, -1);
  const items = splitTopLevel(inner);
  if (items.length >= 2) return items;
  const sequence = expandSequence(inner);
  // Too many to list: as many copies as make the word count as dynamic.
  if (sequence === null) return Array.from({ length: maxAlternatives + 1 }, () => text);
  return sequence?.map((value) => value.replaceAll(/[^A-Za-z0-9]/g, '\\$&'));
}

/**
 * What `$'…'` stands for. unbash drops a backslash and newline in it, which Bash keeps: they're no escape there. And it
 * keeps `\x{…}` as text, which Bash reads as one byte from any number of hex digits (`\x{2d}` is `-`, `\x{141}` is
 * `A`, `\x{}` a NUL). So each such backslash is escaped, each `\x{…}` rewritten as `\xHH`, and the whole string
 * decoded at once, as a NUL (`\c `, `\0`) ends all of it.
 */
function ansiC(part: AnsiCQuotedPart): string {
  const inner = part.text.slice(2, -1);
  let escaped = '';
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== '\\') continue;
    // `\c` makes a control character of what follows, a backslash too (or two: `\c\\`): `\c\x{41}` is one and `x{41}`.
    if (inner[i + 1] === 'c') {
      i += inner.startsWith('\\\\', i + 2) ? 3 : 2;
      continue;
    }
    if (inner[i + 1] === '\n') {
      escaped += `${inner.slice(start, i)}\\\\`;
      start = i + 1;
    } else if (inner.startsWith('x{', i + 1)) {
      const digits = /^[0-9A-Fa-f]*/.exec(inner.slice(i + 3))![0];
      let byte = 0;
      for (const digit of digits) byte = (byte * 16 + Number.parseInt(digit, 16)) & 0xff;
      const end = i + 3 + digits.length + (inner[i + 3 + digits.length] === '}' ? 1 : 0);
      escaped += `${inner.slice(start, i)}\\x${byte.toString(16).padStart(2, '0')}`;
      start = end;
      i = end - 1;
      continue;
    } else if (outOfRange(inner, i) !== undefined) {
      // Bash drops a `\U` past Unicode from 0x80000000, and writes bytes of its own below that; the parser keeps the
      // escape's text. Dropped here, for the code it may hide; a word holding one is only known at run time.
      const end = i + 2 + /^[0-9A-Fa-f]{1,8}/.exec(inner.slice(i + 2))![0].length;
      escaped += inner.slice(start, i);
      start = end;
      i = end - 1;
      continue;
    }
    i++;
  }
  if (start === 0) return part.value;
  const [decoded] = parseWord(`$'${escaped}${inner.slice(start)}'`)?.parts ?? [];
  return decoded?.type === 'AnsiCQuoted' ? decoded.value : inner;
}

/** The value of a `\U` escape at `i` in `$'…'`'s text past U+10FFFF, which Bash doesn't decode as the parser does. */
function outOfRange(inner: string, i: number): number | undefined {
  if (inner[i + 1] !== 'U') return undefined;
  const digits = /^[0-9A-Fa-f]{1,8}/.exec(inner.slice(i + 2))?.[0];
  const value = digits === undefined ? 0 : Number.parseInt(digits, 16);
  return value > 0x10ffff ? value : undefined;
}

/**
 * Whether `$'…'` holds a `\u` or `\U` past ASCII below 0x80000000 (above, Bash drops it). Bash writes those in the
 * locale's encoding when it can convert them, and as the escape's text when it can't, which the locale alone doesn't
 * settle: `$'é'` is `é` in one clean Bash and `é` in another. Or a `\c` before a character past ASCII, which
 * Bash reads by its first byte (`$'\cࠁx'` is empty: a NUL ends it).
 */
function undecodable(part: AnsiCQuotedPart): boolean {
  const inner = part.text.slice(2, -1);
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== '\\') continue;
    // `\c` takes the control character of the next byte, the first of one past ASCII, and leaves the rest.
    if (inner[i + 1] === 'c' && (inner.codePointAt(i + 2) ?? 0) >= 0x80) return true;
    const hex = /^u([0-9A-Fa-f]{1,4})|^U([0-9A-Fa-f]{1,8})/.exec(inner.slice(i + 1));
    const value = hex ? Number.parseInt(hex[1] ?? hex[2]!, 16) : 0;
    if (value >= 0x80 && value < 0x80000000) return true;
    i++;
  }
  return false;
}

/**
 * What every word `text` becomes is known to end with, where a part of it is only known at run time: the text after its
 * last such part, every variable taken as unknown (`.ts` of `"$name".ts`). Nothing when an unquoted one may split it,
 * as each field but the last may end anywhere (`$x.ts` with `x='.env y'`). `null` when it's only numbers (`$((i))`).
 * Nothing either for text that isn't such a word (`…`, what a program reads from its input).
 */
export function knownEnd(text: string): string | null {
  const word = parseWord(text);
  if (!word?.parts || bracesDisagree(word) || braceTexts(word.text, word.parts)) return '';
  const alternatives = resolveParts(word.parts, () => undefined, false);
  if (!alternatives) return '';
  const ends = new Set(alternatives.map(segmentsEnd));
  return ends.size === 1 ? [...ends][0]! : '';
}

function segmentsEnd(segments: Segment[]): string | null {
  if (segments.every((segment) => segment.kind === 'text')) return '';
  if (segments.every((segment) => segment.kind === 'dynamic' && segment.reason === 'arithmetic')) return null;
  let end = '';
  for (const segment of segments) {
    if (segment.kind === 'text') end += segment.value;
    // A glob's matches each end as it does.
    else if (segment.split && segment.reason !== 'arithmetic' && segment.reason !== 'glob') return '';
    else end = '';
  }
  return end;
}

function parseWord(text: string): Word | undefined {
  const script = parse(`: ${text}`);
  const command = script.commands[0]?.command;
  if ((script.errors?.length ?? 0) > 0 || script.commands.length !== 1 || command?.type !== 'Command' || command.suffix.length !== 1)
    return undefined;
  const word = command.suffix[0];
  return word?.type === 'Word' ? word : undefined;
}

/** Splits a brace body at the commas outside nested braces, quotes and escapes. */
function splitTopLevel(text: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (c === quote) quote = undefined;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
    } else if (c === '{') {
      depth++;
    } else if (c === '}') {
      if (depth > 0) depth--;
    } else if (c === ',' && depth === 0) {
      items.push(text.slice(start, i));
      start = i + 1;
    }
  }
  items.push(text.slice(start));
  return items;
}

/**
 * `1..3`, `a..e`, `10..1..3`, `+1..2`: the values of a sequence expression, `undefined` when it isn't one, and `null`
 * when it makes more than `maxAlternatives`. An end written with a leading zero (`01`, `-01`) pads every value to the
 * longer end's width, as `printf %0*d` does.
 */
function expandSequence(text: string): string[] | null | undefined {
  const numeric = /^([+-]?\d+)\.\.([+-]?\d+)(?:\.\.([+-]?\d+))?$/.exec(text);
  const letters = /^([a-zA-Z])\.\.([a-zA-Z])(?:\.\.([+-]?\d+))?$/.exec(text);
  const match = numeric ?? letters;
  // Bash reads a number past the whitespace before it, which a word holds as `\v` or `\f`: not followed.
  if (!match) return /^\s*[+-]?\d+\.\.\s*[+-]?\d+(\.\.\s*[+-]?\d+)?$/.test(text) ? null : undefined;
  // A step past what Bash's integers hold makes no sequence, and a bigger one than JavaScript's isn't followed.
  if (match[3] !== undefined && !Number.isSafeInteger(Number(match[3]))) return null;
  const from = numeric ? Number(match[1]) : match[1]!.charCodeAt(0);
  const to = numeric ? Number(match[2]) : match[2]!.charCodeAt(0);
  const size = Math.abs(Number(match[3] ?? 1));
  const step = size > 0 ? size : 1;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || Math.abs(to - from) / step >= maxAlternatives) return null;
  const padded = numeric && (/^-?0\d/.test(match[1]!) || /^-?0\d/.test(match[2]!));
  const width = padded ? Math.max(match[1]!.length, match[2]!.length) : 0;
  const format = (n: number) => (n < 0 ? `-${String(-n).padStart(width - 1, '0')}` : String(n).padStart(width, '0'));
  const values: string[] = [];
  for (let n = from; from <= to ? n <= to : n >= to; n += from <= to ? step : -step)
    values.push(numeric ? format(n) : String.fromCharCode(n));
  // Between `Z` and `a` are `[`, `\`, `]`, `^`, `_` and a backquote, which Bash makes words of its own way.
  if (!numeric && values.some((value) => !/^[A-Za-z]$/.test(value))) return null;

  return values;
}

/**
 * Whether an unquoted `[` and a later unquoted `]` make a bracket expression across the word's pieces, which Bash
 * globs once they're joined: `{.en[,}v]`, or `.en[v$x` with `x=']'`. One within a single piece the parser already
 * reads as a glob.
 */
function bracketed(word: Alternative): boolean {
  let open = false;
  for (const segment of word) {
    if (segment.kind !== 'text') continue;
    const pattern = segment.split ? segment.value : segment.pattern;
    if (pattern === undefined) continue;
    if (open && pattern.includes(']')) return true;
    const at = pattern.indexOf('[');
    if (at === -1) continue;
    if (pattern.includes(']', at + 1)) return true;
    open = true;
  }
  return false;
}

/** Text as pathname expansion sees it: a character a backslash escapes matches only itself, so it's no `[` or `]`. */
function unescaped(text: string): string {
  return text.replaceAll(/\\[\s\S]/g, '\0');
}

/**
 * Field splitting on default `IFS`: unquoted expansions split, quoted text joins its neighbours. Known values don't
 * split in a `whole` word, though they still match files.
 */
function toArgs(word: Alternative, text: string, whole = false): Arg[] {
  // The pattern a glob matches with, where every part of it is known.
  const pattern = (segments: Segment[]): string | undefined =>
    segments.every((segment) => segment.kind === 'text' || segment.pattern !== undefined)
      ? segments.map((segment) => (segment.kind === 'text' ? segment.value : segment.pattern)).join('')
      : undefined;
  if (bracketed(word)) return [dynamicArg(text, 'glob', true, '', pattern(word))];
  // An unquoted known value is a pattern too: `x='*'; cat $x` names the files it matches.
  const alternative = word.map((segment): Segment => {
    if (segment.kind !== 'text' || !segment.split) return segment;
    if (/[*?[]|[@!+]\(/.test(segment.value)) return { kind: 'dynamic', reason: 'glob', split: true, pattern: segment.value };
    return whole ? { ...segment, split: false } : segment;
  });
  const dynamic = alternative.filter((segment) => segment.kind === 'dynamic');
  if (dynamic.length > 0) {
    let prefix = '';
    for (const segment of alternative) {
      if (segment.kind === 'dynamic' || segment.split) break;
      prefix += segment.value;
    }
    const reason = dynamic.find((segment) => segment.reason !== 'variable')?.reason ?? dynamic[0]!.reason;
    // A known value splits too: `"$(cmd)"$x` with `x='a b'` is two words.
    const splits = alternative.some((segment) => segment.split && (segment.kind === 'dynamic' || /[ \t\n]/.test(segment.value)));
    return [dynamicArg(text, reason, splits, prefix, reason === 'glob' ? pattern(alternative) : undefined)];
  }
  const fields: string[] = [];
  let current = '';
  let started = false;
  for (const segment of alternative as Extract<Segment, { kind: 'text' }>[]) {
    if (!segment.split) {
      current += segment.value;
      started = true;
      continue;
    }
    segment.value.split(/[ \t\n]+/).forEach((piece, i) => {
      if (i > 0 && (started || current)) {
        fields.push(current);
        current = '';
        started = false;
      }
      current += piece;
      if (piece) started = true;
    });
  }
  if (started || current) fields.push(current);
  return fields.map((value) => ({ kind: 'static', value }));
}
