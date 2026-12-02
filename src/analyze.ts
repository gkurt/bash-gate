import ignore, { type Ignore } from 'ignore';
import {
  forEachChild,
  parse,
  type AndOr,
  type ArithmeticExpression,
  type Assignment,
  type Command,
  type CommandNode,
  type CompoundList,
  type Function as FunctionNode,
  type ParsedScript,
  type PipelineNode,
  type Redirection,
  type Statement,
  type SyntaxNode,
  type Word,
  type WordPart,
} from 'unbash';
import { assignment, emptyParsed, flag, normalize, rehearse, type Parsed } from './argv.ts';
import { Changes, compare, Probe, type FileSystem } from './files.ts';
import { gitlinks } from './gitindex.ts';
import { huskyHook, huskyStub } from './husky.ts';
import { basename, followsLinks, isSystemPath, resolvePath } from './paths.ts';
import {
  arithmeticNames,
  expandedNames,
  gitCredential,
  printsEnvironment,
  secretDirectory,
  secretFile,
  secretDirectories,
  secretGlob,
  secretSuffix,
  secretVariable,
} from './secrets.ts';
import { extraction, gitConfig, gitPrintsConfig, mayTake, signsTags, specFor, tagWithoutMessage } from './specs.ts';
import type { Analysis, Arg, Effect, FindingKind, Invocation } from './types.ts';
import {
  bracesDisagree,
  decodeAnsiC,
  dynamicArg,
  expandText,
  expandsBraces,
  joinStatic,
  knownEnd,
  resolveValue,
  resolveWord,
  resolveWords,
  subscriptEnd,
  type Lookup,
  type Value,
} from './words.ts';

/** What the analysis knows of where the command runs. */
export interface Environment {
  /**
   * The absolute directory the script starts in: relative globs in rules match from it. Without it, paths stay relative
   * to wherever that is, and an absolute path may be anywhere against it.
   */
  cwd?: string;
  /** Variables the shell starts with. Any other variable read before it's set is dynamic. */
  env?: Record<string, string>;
  /**
   * The filesystem before the command runs. Git config, hooks, npm scripts and SSH config files are read from it and
   * walked as code, and paths are resolved through symlinks. A file the script may change before it's read, or a path
   * it may put a symlink on, is unknown. Give an absolute `cwd` with it: otherwise any write makes later reads unknown.
   */
  fs?: FileSystem;
  /** How deep code inside code (`bash -c "eval '…'"`) is followed before the analysis gives up on it. */
  maxDepth?: number;
}

/** What the shell knows at a point in the script. */
interface State {
  vars: Map<string, Value>;
  exported: Set<string>;
  /** Functions by name: every definition that may be current, and whether it may not be defined at all. */
  functions: Map<string, { bodies: Body[]; maybeUndefined: boolean }>;
  exportedFunctions: Set<string>;
  aliases: Map<string, Alias>;
  aliasesUnknown: boolean;
  /** `shopt -s expand_aliases` (or POSIX mode): on, off, or `undefined` when it may be either. */
  expandAliases: boolean | undefined;
  /** POSIX mode: on, off, or `undefined` when it may be either. */
  posix: boolean | undefined;
  /** `hash -p` paths by name; `undefined` for one set dynamically. */
  hashed: Map<string, string | undefined>;
  /** Whether any name may have a path the analysis doesn't know (`BASH_CMDS` assigned). */
  hashUnknown: boolean;
  /** Variables that may be namerefs (`declare -n`): assigning or unsetting one changes another variable. */
  refs: Set<string>;
  /** Variables that may hold a secret the script read (`t=$GITHUB_TOKEN`, `x=$(cat .env)`, `read l < .env`). */
  secretVars: Set<string>;
  /** Descriptors the shell opened on files for reading (`exec 3< .env`): what a later `<&3` reads. */
  inputs: Map<number, Arg[]>;
  /** The shell options in `followed`, by name: on, or `undefined` when it may be either. Absent is off. */
  options: Map<string, boolean | undefined>;
  /** Exported variables and functions that may not be: a shell started now may not get them. */
  maybeExported: Set<string>;
  maybeExportedFunctions: Set<string>;
  /** Builtins turned off with `enable -n`: the name runs the program instead. */
  disabled: Set<string>;
  /** Builtins `enable -n` turned off on some paths only: the name may run either. */
  maybeDisabled: Set<string>;
  /** Variables with the integer attribute (`declare -i`): what they're assigned is evaluated as arithmetic. */
  integers: Set<string>;
  /** Read-only variables, each with the value it keeps: a later assignment or `unset` fails and leaves it. */
  frozen: Map<string, Value>;
  /** Those of `integers` that may not have it: what they're assigned is only known at run time. */
  maybeIntegers: Set<string>;
  /** The function calls being run, innermost last, and the variables each made local. */
  frames: Frame[];
  /**
   * Variables whose case Bash changes when they're assigned (`declare -u`, `-l`, `-c`): `undefined` when it may or may
   * not, or differently.
   */
  cases: Map<string, Case | undefined>;
  cwd: string | undefined;
  /**
   * Set by a `cd` that may fail: where the shell still is if the command that just ran failed, while `cwd` is where it
   * is if it succeeded. `&&`, `||`, `!` and `if` read the status; any other next command makes it either.
   */
  failedCwd: { cwd: string | undefined } | undefined;
  /** Directories a `cd` named: where the shell may be once `cwd` is no longer known (`cd ~/.ssh; cat mykey`). */
  entered: Set<string>;
  /**
   * Code that may run between any two commands from now on (a trap action, a prompt string), by where it's set (a
   * signal, a variable). Each slot may hold several: what was set on different ways through the script.
   */
  later: Map<string, Later[]>;
}

/** Code that runs later: `walk` walks it in a state, silently or not. `key` says where it was set and what it is. */
interface Later {
  key: string;
  /** Walks the code in `state`, at the point `at` where it runs. */
  walk: (state: State, at: Context) => void;
}

/**
 * The context code set earlier runs in: where it was set, but in the function it runs in (or none), as Bash runs it:
 * `local` in a trap or `PS4` acts on the function it fires in.
 */
function runningAt(set: Context, at: Context): Context {
  return { ...set, silent: at.silent, calls: at.calls, returns: at.returns };
}

/**
 * The aliases a command is parsed with. Bash expands aliases while parsing, and parses a line (or a compound command
 * spanning lines) before running any of it, so a command sees the aliases defined before its line began.
 */
interface Aliases {
  table: Map<string, Alias>;
  unknown: boolean;
  expand: boolean | undefined;
}

/**
 * An alias: its value, unknown (`undefined`) for a dynamic definition or one that differs between branches, and
 * whether it may not be defined at all (defined or removed in one branch only).
 */
interface Alias {
  value: string | undefined;
  maybe: boolean;
}

/**
 * A function call's own variables: `locals` it surely made local, put back when it returns, and `unknown` ones it may
 * have (`if c; then local x; fi`), or whose global was changed under it (`declare -g`): only known at run time after.
 */
interface Frame {
  locals: Set<string>;
  /** What each of `locals` was outside when it was made local, which is what the return puts back. */
  outer: Map<string, Outer>;
  unknown: Set<string>;
  /** `local -`: the `set` options as they were, which the return puts back, and whether it may not have run. */
  saved?: SavedOptions;
}

/** A variable's value and attributes outside a function call, as `local` found them. */
interface Outer {
  value: Value | undefined;
  exported: boolean;
  integers: boolean;
  maybeIntegers: boolean;
  cased: boolean;
  case: Case | undefined;
}

/** POSIX mode, `expand_aliases` and the followed `set` options, as `local -` saves them. */
interface SavedOptions {
  posix: boolean | undefined;
  expandAliases: boolean | undefined;
  set: Map<string, boolean | undefined>;
  maybe: boolean;
}

/** A function definition, with the aliases its body was parsed with. */
interface Body {
  node: FunctionNode;
  aliases: Aliases;
  /** The code it was defined in, which its positions index, wherever it's called from. */
  source: string;
  outer?: [number, number];
}

/** Where `break` and `continue` leave a loop: the state at each, which holds after it or as it goes round. */
interface Jumps {
  breaks: State[];
  continues: State[];
}

/** A loop settled from some state: what held then, and the jumps its walks left at the loops and call outside it. */
interface Settled {
  state: State;
  escapes: State[][];
}

/** Where the walk is: the source positions index, and how it got there. */
interface Context {
  source: string;
  /** Its standard output doesn't reach the script's: piped, redirected to a file, or taken by `$(…)` or `<(…)`. */
  captured?: boolean;
  /** In a `>(…)`, whose output is the script's own. */
  outputSubstitution?: boolean;
  /** The loops it's in, innermost last, in this function or shell: `break` and `continue` reach them. */
  loops: Jumps[];
  /** In a function call, the states at each `return`: they hold after the call, as the end of the body does. */
  returns?: State[];
  /** For code parsed from a string, the span of what holds it in the top-level source. */
  outer?: [number, number];
  aliases: Aliases;
  /**
   * Aliases whose text Bash is reading, by where that text is in `source`: a word in it isn't expanded as that alias
   * again. Bash stops reading an alias's text at its end, so a word after it may be the alias again.
   */
  expanding: Expanding[];
  /** Where in `source` the words were looked up as aliases already, as Bash read an alias's text: none is again. */
  settled: number;
  /** For an alias's text, the rest of the line it replaced a command of, which Bash reads on into. */
  after?: string;
  nesting: string[];
  via: string[];
  depth: number;
  /** Function bodies being called, so recursion stops even when a name is redefined. */
  calls: FunctionNode[];
  /** Reached through `env`, `sudo`, `xargs`, `exec`…: no aliases, functions or builtins, only programs. */
  externalOnly: boolean;
  /** Files a compound command's redirections write and read, for each command in it. */
  writes: Arg[];
  reads: Arg[];
  /** Walking a loop body once to see what it changes: nothing is recorded. */
  silent: boolean;
  /** Code run with arguments appended (`mapfile -C`, a git shell alias): every command in it may get more. */
  open: boolean;
  /** Runs alongside the rest of the script (`&`, `<(…)`): what it reads may be written by what comes after. */
  concurrent: boolean;
  /** What the other commands of a pipeline it's in may write while it runs, as far as they're known. */
  alongside?: Written[];
  /**
   * Variables of a temporary environment around the command or a function call it's in (`x=a f`): a local of the
   * same name may start with its value.
   */
  temporary?: Set<string>;
  /**
   * Those of `temporary` a builtin exported or made read-only, for the command they're around (at `depth`, in
   * `calls`). Run as that command (`x=a export x`, `x=a command export x`), Bash keeps them after it, with the value
   * they have then (`true`). Run in code it reads (`eval`, `source`) Bash takes them back, and in a function it calls,
   * Bash 5.2 keeps them and 5.3 doesn't (`false`): the value is only known at run time. `before` is what each held
   * before the temporary environment, which a local made of one by that command puts back at return.
   */
  kept?: { depth: number; calls: FunctionNode[]; names: Map<string, boolean>; before: Map<string, Value | undefined> };
  /**
   * Text Bash parses only as it expands it (a here-document's body, a subscript or arithmetic expanded again): in POSIX
   * mode, its substitutions are parsed without aliases. Code parsed later (`eval`) has them again.
   */
  late?: boolean;
  /**
   * In a command substitution inside double quotes (`"$(…)"`), where Bash decodes a `$'…'` in a `${…}` operand, then
   * expands what it holds. Code parsed later (`eval`) is read as usual.
   */
  quoted?: boolean;
}

/** A simple command on its way to running. */
interface Call {
  span: [number, number];
  writes: Arg[];
  reads: Arg[];
  /** The command as written, when its command word is a plain word, which aliases may replace. */
  command?: Command;
  /** `command name`: functions are skipped. */
  noFunctions: boolean;
  open: boolean;
  cwd: string | undefined;
  home: string | undefined;
  /** `XDG_CONFIG_HOME` when it's an absolute path: where git's and others' configuration is, in place of `~/.config`. */
  xdg?: string;
  /** With `cwd` unknown, the directories a `cd` named before: it may be in any of them. */
  entered?: string[];
  /**
   * Its words, redirections or here-documents expand a variable that may hold a secret (`$GITHUB_TOKEN`): `traced`
   * when `set -x` may be on, which shows it even to a test.
   */
  secrets?: true | 'traced';
  /** The secrets it expands are only in part (`${#GITHUB_TOKEN}`): read, but not printed whole. */
  partial?: true;
  /** A glob's wildcards may match a leading dot (`dotglob`). */
  dots?: true;
  /** The file it runs isn't known: `Invocation.unplaced`. */
  unplaced?: true;
  /** The invocation already recorded for it, which what's found after (a git hook) may mark `unplaced`. */
  recorded?: Invocation;
}

/**
 * Syntax of Bash's that dash reads otherwise or not at all: `&>`, `|&`, `((` (not `$((`), `$'…'`, `$"…"`, `$[…]`,
 * `<<<`, process substitution, `[[`, `;&`, brace expansion, `function`, `select`, `coproc`, arrays, expansions
 * POSIX doesn't have (`${x:1}`, `${x/a/b}`, `${x^}`, `${x,}`, `${!x}`, `${x@Q}`, `${a[0]}`), and `time`, a program
 * to dash (`time -o file cmd` writes the file).
 */
const bashOnly =
  /&>|\|&|(^|[^$])\(\(|\$['"[]|<<<|[<>]\(|\[\[|;;?&|\{[^\s{}]*(,|\.\.)[^\s{}]*\}|(^|[\s;&|(])(function|select|coproc)\s|\w=\(|\$\{(!|\w+(\[|:[\s\d]|\/|\^|,|@))|(^|[;&|({}\n`]|\$\(|\b(then|do|else|elif|!))\s*time(?=[\s;&|)]|$)/;

/**
 * Builtins Bash has and dash doesn't, where a command starts: under dash they're not found and the rest runs on
 * without what they did (`c=rm; declare c=echo; $c`, `shopt -u expand_aliases`).
 */
const bashBuiltins =
  /(^|[;&|({}\n`]|\$\(|\b(then|do|else|elif|time|!))\s*(declare|typeset|shopt|source|builtin|let|mapfile|readarray|pushd|popd|dirs|enable|compgen|complete|compopt|caller|disown|suspend|logout|help)(?=[\s;&|)]|$)/;

/**
 * `alias` or `unalias` with an option, which dash reads otherwise: `alias -x echo='touch m'` is refused by Bash, and
 * dash defines the alias after it reports `-x`.
 */
const dashAliasOptions = /(^|[;&|({}\n`]|\$\(|\b(then|do|else|elif|!))\s*(un)?alias\s+-/;

/** Words Bash reads as reserved where a command starts, and expands an alias of. */
const reservedWords = new Set([
  '!',
  'case',
  'coproc',
  'do',
  'done',
  'elif',
  'else',
  'esac',
  'fi',
  'for',
  'function',
  'if',
  'in',
  'select',
  'then',
  'time',
  'until',
  'while',
  '{',
  '}',
  '[[',
  ']]',
]);
/** The builtins Bash calls special, POSIX's and `source`: in POSIX mode, Bash finds them before functions. */
const specialBuiltins = new Set([
  'break',
  ':',
  '.',
  'continue',
  'eval',
  'exec',
  'exit',
  'export',
  'readonly',
  'return',
  'set',
  'shift',
  'source',
  'times',
  'trap',
  'unset',
]);
const builtins = new Set(
  ': . [ alias bg bind break builtin caller cd command compgen complete compopt continue declare dirs disown echo enable eval exec exit export false fc fg getopts hash help history jobs kill let local logout mapfile popd printf pushd pwd read readarray readonly return set shift shopt source suspend test times trap true type typeset ulimit umask unalias unset wait'.split(
    ' ',
  ),
);

/** The option names `set -o` takes in Bash 5.3. */
const setOptions = new Set(
  'allexport braceexpand emacs errexit errtrace functrace hashall histexpand history ignoreeof interactive-comments keyword monitor noclobber noexec noglob nolog notify nounset onecmd physical pipefail posix privileged verbose vi xtrace'.split(
    ' ',
  ),
);

/**
 * Variables that change what runs, where it's looked up or which host it calls, for the shell or the programs it starts
 * (prompt strings and `PROMPT_COMMAND` are walked as code instead).
 */
const sensitive =
  /^(PATH|PWD|POSIXLY_CORRECT|MAGIC|INPUTRC|LOCPATH|RIPGREP_CONFIG_PATH|BASH_FUNC_.+|EXECIGNORE|BASH_ENV|ENV|IFS|SHELLOPTS|BASHOPTS|BASH_LOADABLES_PATH|TEXTDOMAIN|TEXTDOMAINDIR|CDPATH|HOME|ZDOTDIR|TMPDIR|XDG_CONFIG_HOME|XDG_CACHE_HOME|XDG_DATA_HOME|LD_[A-Z_]+|DYLD_[A-Z_]+|OPENSSL_\w+|SSL_CERT_(FILE|DIR)|CURL_CA_BUNDLE|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|COREPACK_\w+|BUN_CONFIG_\w+|BUN_INSTALL\w*|GIT_[A-Z0-9_]+|GH_(PAGER|EDITOR|BROWSER|CONFIG_DIR|PATH|HOST|REPO)|(HTTPS?|ALL)_PROXY|(https?|all)_proxy|BROWSER|PAGER|MANPAGER|MANOPT|SHELL|GCONV_PATH|GNUPGHOME|SSLKEYLOGFILE|GNUTLS_KEYLOGFILE|BUN_INSPECT\w*|BIOME_LOG_PATH|(HOST_|TARGET_)?(CC|CXX|CPP|AR|LD|RANLIB)(_\w+)?|(HOST_|TARGET_)?(C|CXX|CPP|LD)FLAGS(_\w+)?|pnpm_config_\w+|PNPM_CONFIG_\w+|EDITOR|VISUAL|LESS|LESSOPEN|LESSCLOSE|LESSKEY\w*|NODE_OPTIONS|BUN_OPTIONS|CARGO|CARGO_[A-Z0-9_]+|RUSTC(_\w+)?|RUSTDOC|RUSTFMT|__CARGO_\w+|GAWK_PERSIST_FILE|MANPATH|MANROFFOPT|MANROFFSEQ|MANSECT|MAN_\w+|GROFF_\w+|INFOPATH|GH_TELEMETRY\w*|XDG_STATE_HOME|BUN_JSC_\w+|BUN_TMPDIR|BUN_CRASH_REPORT_URL|BUN_COMPILE_TARGET_TARBALL_URL|BUN_TCC_OPTIONS|BUN_WATCHER_TRACE|BUN_BYTECODE_\w+|SSH_SK_HELPER|SSH_SK_PROVIDER|LOCALDOMAIN|RES_OPTIONS|HOSTALIASES|BASH_XTRACEFD|PS_PERSONALITY|CMD_ENV|I_WANT_A_BROKEN_PS|_POSIX2_VERSION|RUSTFLAGS|RUSTDOCFLAGS|RUSTUP_\w+|NODE_PATH|PYTHONPATH|PYTHONSTARTUP|PYTHONHOME|PERL5OPT|PERL5LIB|PERLLIB|RUBYOPT|RUBYLIB|SSH_ASKPASS|SUDO_ASKPASS|[Nn][Pp][Mm]_[Cc][Oo][Nn][Ff][Ii][Gg]_\w+|FUNCNEST|HISTFILE|HISTFILESIZE|PKG_CONFIG\w*|CMAKE\w*|PROTOC\w*|PYO3_\w+|LIBCLANG_PATH|CLANG_PATH|LLVM_CONFIG_PATH|BINDGEN_\w+|KUBECONFIG|KUBERC|KUBECTL_\w+|KUBE_EDITOR|KUBECACHEDIR|HELM_\w+|TF_CLI_ARGS\w*|TF_CLI_CONFIG_FILE|TERRAFORM_CONFIG|TF_DATA_DIR|TF_PLUGIN_CACHE\w*|TF_REATTACH_PROVIDERS|TF_STACKS_\w+|TF_LOG_PATH|TF_WORKSPACE|TAR_OPTIONS|RSYNC_RSH|RSYNC_CONNECT_PROG|WGETRC|CURL_HOME|ZIPOPT|GLOBIGNORE|COMPILER_PATH|GCC_EXEC_PREFIX|LIBRARY_PATH|CPATH|C_INCLUDE_PATH|CPLUS_INCLUDE_PATH|OBJC_INCLUDE_PATH|BUN_RUNTIME_TRANSPILER_CACHE_PATH|NODE_REDIRECT_WARNINGS|NODE_V8_COVERAGE|NODE_COMPILE_CACHE\w*)$/;

/**
 * Redirections that may leave the shell's output or errors on a file opened for reading: `1<f`, `<>`, `{fd}<f` (which
 * stays open after its command, on 10 or the next one free), and a copy of any descriptor but 0, 1 and 2 (`>&3`, `>&10`,
 * `>&"10"`, `>&$fd`).
 */
const opensOutputs = /[\d}]<(?![<(])|<>|>&(?!\s*[012]-?(?![\w"'$\\{]))/;

/** Whether writing `path` writes the file a descriptor is open on, which may have been opened for reading. */
function reopens(path: string, outputsRead: boolean): boolean {
  const device = /^\/dev\/(stdin|stdout|stderr|fd\/\d+)$/.exec(path.replace(/\/+/g, '/'))?.[1];
  return device !== undefined && (outputsRead || (device !== 'stdout' && device !== 'stderr'));
}

/**
 * Which of the script's outputs a path is: standard output or error by any spelling (`/dev/stdout`, `/dev/fd/2`,
 * `/proc/self/fd/1`, `/dev/./stdout`), or the terminal (`/dev/tty`, `/dev/pts/0`).
 */
function outputDevice(path: string): 1 | 2 | 'tty' | undefined {
  const device = path.replace(/\/+/g, '/').replace(/\/(\.\/)+/g, '/');
  const named: Record<string, 1 | 2> = { '/dev/stdout': 1, '/dev/stderr': 2 };
  const fd = /^\/(dev\/fd|proc\/(self|thread-self)\/fd)\/([12])$/.exec(device)?.[3];
  if (fd) return fd === '1' ? 1 : 2;
  return named[device] ?? (/^\/dev\/(tty|console|pts\/\d+)$/.test(device) ? 'tty' : undefined);
}

/**
 * Where redirections leave standard output: `file` somewhere but the script's output (a file, closed), `output` sent
 * back to it on purpose (`>&2`, `>&3`, `/dev/tty`, `>(…)`), which a capture around the command doesn't take, or
 * `inherited`. Replayed in order, so `>f 2>&1` and `2>&1 >f` differ. A target only known at run time counts as output.
 */
function stdout(redirects: readonly Redirection[]): 'file' | 'output' | 'inherited' {
  // Where each descriptor goes: the standard output it inherited (a pipe or `$(…)` around it, or the script's), a file,
  // or the script's output some other way (its error, the terminal, a descriptor opened before).
  type Place = 'inherited' | 'file' | 'output';
  const fds: Record<number, Place> = { 1: 'inherited', 2: 'output' };
  const place = (word: Word | undefined): Place => {
    // A process substitution (`> >(cat)`) is a command whose own output is the script's.
    if (!word || /[$`*?[]/.test(word.text) || /^[<>]\(/.test(word.text)) return 'output';
    const device = outputDevice(word.value);
    if (device === 'tty') return 'output';
    return device === undefined ? 'file' : (fds[device] ?? 'output');
  };
  for (const redirect of redirects) {
    if (redirect.type !== 'Redirect') continue;
    const descriptor = redirect.descriptor;
    if (descriptor && descriptor.type !== 'FileDescriptor') continue;
    const fd = descriptor?.value ?? (redirect.operator.startsWith('<') ? 0 : 1);
    const target = redirect.target;
    switch (redirect.operator) {
      case '>':
      case '>>':
      case '>|':
        fds[fd] = place(target);
        break;
      case '&>':
      case '&>>':
        fds[1] = fds[2] = place(target);
        break;
      case '<>':
        if (fd !== 0) fds[fd] = place(target);
        break;
      case '>&':
      case '<&': {
        const value = target && !/[$`]/.test(target.text) ? target.value : undefined;
        if (value === '-') fds[fd] = 'file';
        else if (value !== undefined && /^\d+$/.test(value)) fds[fd] = fds[Number(value)] ?? 'output';
        else if (!descriptor && redirect.operator === '>&') fds[1] = fds[2] = place(target);
        else fds[fd] = 'output';
        break;
      }
      case '<':
      default:
    }
  }
  return fds[1] ?? 'output';
}

/** Whether what a command prints is captured, after its own redirections: to a file, or back to the script's output. */
function captures(ctx: Context, redirects: readonly Redirection[]): boolean {
  const place = stdout(redirects);
  return place === 'inherited' ? !!ctx.captured : place === 'file';
}

/** Builtins that read their input and print none of it. */
const quietReaders = /^(read|mapfile|readarray|true|false|:)$/;

/** Programs that run another command, whose output they pass on. */
const passesOn =
  /^(env|command|builtin|exec|nice|nohup|timeout|sudo|doas|stdbuf|xargs|setsid|time|eval|bash|sh|dash|ksh|mksh|zsh|script|watch|chroot|ionice|taskset|flock|unbuffer)$/;

/**
 * A pipeline's command that may copy its input to the script's output whole: one not redirected to a file that is a
 * copying program, a command it runs (`env cat`, `xargs echo`), a function, compound or program the analysis doesn't
 * know (`| while read l; do echo "$l"; done`), or a name only known at run time. Only a known program that doesn't copy
 * (`| wc -l`, `| grep`) keeps it.
 */
function copiesThrough(node: CommandNode): boolean {
  if (node.type !== 'Command') return true;
  if (!node.name) return false;
  if (/[$`]/.test(node.name.text)) return true;
  if (stdout(node.redirects) === 'file') return false;
  const name = node.name.value.slice(node.name.value.lastIndexOf('/') + 1);
  if (quietReaders.test(name)) return false;
  // A word in single quotes is its text; one that expands something is only known at run time.
  const words = node.suffix.flatMap((item) =>
    item.type === 'Word' ? [/^'[^']*'$/.test(item.text) || !/[$`*?[{~\\]/.test(item.text) ? item.value : undefined] : [],
  );
  const lines = passesLines(name, words);
  if (lines !== undefined) return lines;
  const spec = specFor(name);
  return !spec || !!spec.copies || passesOn.test(name);
}

/** A `tee` in a pipeline that also writes to the script's output (`tee /dev/stderr`, `tee >(cat >&2)`). */
function teesToOutput(node: CommandNode): boolean {
  if (node.type !== 'Command' || node.name?.value !== 'tee') return false;
  return node.suffix.some((word) => word.type === 'Word' && (/^[<>]\(/.test(word.text) || outputDevice(word.value) !== undefined));
}

/** Programs whose arguments name files they don't read the contents of. */
const contentBlind =
  /^(echo|printf|ls|stat|test|\[|touch|mkdir|rmdir|rm|unlink|basename|dirname|realpath|readlink|which|type|command|du|chmod|chown|chgrp|find|cd|pushd|popd|true|false|:)$/;

/**
 * Git's config files and what holds a remote's URL: a repository's, a submodule's and a worktree's config, the old
 * `remotes` and `branches` files, `.gitmodules`, the user's and the system's.
 */
const gitConfigFile =
  /(^|\/)\.git\/(.+\/)?(config|config\.worktree)$|(^|\/)\.git\/(.+\/)?(remotes|branches)\/[^/]+$|(^|\/)\.gitmodules$|\/\.gitconfig$|\/\.config\/git\/config$|^\/etc\/gitconfig$/i;

/**
 * A package script as bun 1.4 runs it: it rewrites `npm run `, `yarn run ` and `pnpm run ` to `bun run `, and `npx `
 * and `pnpx ` to `bun x `, as text (in a quoted word too), but not after a word character, `=` or `-`.
 */
function bunRewritten(script: string): string {
  return script.replaceAll(/(^|[^\w=-])(?:npm|yarn|pnpm) run /g, '$1bun run ').replaceAll(/(^|[^\w=-])(?:p?npx|pnpm dlx) /g, '$1bun x ');
}

/** One part of a glob as a regular expression, its wildcards matching a leading dot too. */
function globRegExp(part: string): RegExp {
  let source = '';
  for (let i = 0; i < part.length; i++) {
    const char = part[i]!;
    const end = char === '[' ? part.indexOf(']', i + 2) : -1;
    if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '\\' && i + 1 < part.length) {
      source += escapeRegExp(part[++i]!);
    } else if (end !== -1) {
      const set = part.slice(i + 1, end).replaceAll('\\', '\\\\');
      source += /^[!^]/.test(set) ? `[^/${set.slice(1)}]` : `[${set}]`;
      i = end;
    } else {
      source += escapeRegExp(char);
    }
  }
  try {
    return new RegExp(`^${source}$`, 'i');
  } catch {
    return /^/;
  }
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`);
}

/** A `HEAD` git takes: a branch's name, or a commit's. */
const gitHead = /^(ref:\s*refs\/|[0-9a-fA-F]{40})/;

/** Whether a glob, as its parts, may match `path`. */
function globFits(parts: readonly string[], path: string): boolean {
  const names = path.split('/').filter(Boolean);
  return names.length === parts.length && parts.every((part, i) => globRegExp(part).test(names[i]!));
}

/**
 * What a program that reads directories whole reads: the directories it's given (`grep -r`, `-R`, `rg`, `diff`, `git
 * grep --no-index` or `--untracked`, `git diff --no-index`, a magic directory of `file -m`), whether hidden files among
 * them (rg reads none without `--hidden` or `-uu`, unless an ignore file lets them in), and the globs it limits files to
 * (`--include`, rg's `-g`). An option the spec doesn't know may make it recursive.
 */
function recursiveRead(
  program: string | null,
  parsed: Parsed,
): { roots: Arg[]; hidden: boolean; include: string[]; ignores?: boolean } | undefined {
  const values = (name: string) => (parsed.options[name] ?? []).filter((value): value is Arg => value !== true);
  const statics = (names: string[]) => names.flatMap(values).flatMap((arg) => (arg.kind === 'static' ? [arg.value] : []));
  const unknown = parsed.unknownOptions.length > 0 || parsed.maybeOptions;
  // The first word is the pattern, unless options give it.
  const patterned = (given: boolean) => (given ? parsed.positionals : parsed.positionals.slice(1));
  if (program === 'grep' || program === 'egrep' || program === 'fgrep') {
    if (!unknown && !['--recursive', '--dereference-recursive', '--directories'].some((name) => parsed.options[name])) return undefined;
    const given = ['--regexp', '--file'].some((name) => parsed.options[name]);
    const include = statics(['--include']);
    // An `--exclude` before the first `--include` makes grep read every file neither names: with one given, none is left out.
    const excluded = ['--exclude', '--exclude-from', '--exclude-dir'].some((name) => parsed.options[name]);
    return {
      roots: [...parsed.reads, ...patterned(given)],
      hidden: true,
      include: !excluded && include.length === values('--include').length ? include : [],
    };
  }
  if (program === 'rg') {
    // `--files` prints the names it would search, not what's in them.
    if (parsed.options['--files']) return undefined;
    const given = ['--regexp', '--file'].some((name) => parsed.options[name]);
    const globs = values('--glob').length + values('--iglob').length;
    const globbed = statics(['--glob', '--iglob']);
    // A glob that picks files is checked before rg's hidden and ignored names, so it reads those it picks.
    const include = globbed.filter((glob) => !glob.startsWith('!'));
    const picks = include.length > 0 || globbed.length < globs;
    const hidden = unknown || picks || !!parsed.options['--hidden'] || (parsed.options['--unrestricted']?.length ?? 0) >= 2;
    // Braces rg expands and `ignore` doesn't, and types, may pick any.
    const limited =
      globbed.length === globs && include.length > 0 && !include.some((glob) => glob.includes('{')) && !parsed.options['--type'];
    return { roots: [...parsed.reads, ...patterned(given)], hidden, include: limited ? include : [], ignores: !hidden };
  }
  // A recursive copy that follows symlinks (`cp -rL`) copies what each leads to: the copy then holds it as a file.
  if (program === 'cp') {
    const recursive = parsed.options['--recursive'] || parsed.options['--archive'];
    if (!unknown && !(recursive && parsed.options['--dereference'])) return undefined;
    return { roots: parsed.reads, hidden: true, include: [] };
  }
  // Given a directory, diff compares each file in it, hidden ones too (`diff -N . empty` prints them whole), and those
  // below with `-r` (`--rec`).
  if (program === 'diff') return { roots: parsed.reads, hidden: true, include: [] };
  // `file -m` reads each file of a magic directory, but hidden ones, and prints the lines it can't read.
  if (program === 'file') {
    const magic = values('--magic-file').flatMap((arg): Arg[] =>
      arg.kind === 'static' ? arg.value.split(':').flatMap((value) => (value === '' ? [] : [{ kind: 'static', value }])) : [],
    );
    return magic.length > 0 ? { roots: magic, hidden: false, include: [] } : undefined;
  }
  const command = parsed.subcommands[0];
  // `git add -f` stages what's ignored too, where `git diff --cached` prints it: each file under what it names, or
  // under the working directory for `-A`.
  if (program === 'git' && command === 'add') {
    if (!unknown && !parsed.options['--force']) return undefined;
    return { roots: parsed.positionals.length > 0 ? parsed.positionals : [{ kind: 'static', value: '.' }], hidden: true, include: [] };
  }
  if (program !== 'git' || (command !== 'grep' && command !== 'diff')) return undefined;
  if (!parsed.maybeOptions && !parsed.unknownOptions.some((name) => /^--(no-index|untracked|no-exclude-standard)$/.test(name)))
    return undefined;
  if (command === 'diff') return { roots: parsed.positionals, hidden: true, include: [] };
  const paths = patterned(!!parsed.options['-e']);
  return { roots: paths.length > 0 ? paths : [{ kind: 'static', value: '.' }], hidden: true, include: [] };
}

/** Variables Bash makes read-only as it starts: assigning one is an error. */
const bashReadonly = ['BASHOPTS', 'BASH_VERSINFO', 'EUID', 'PPID', 'SHELLOPTS', 'UID'];

/**
 * Whether arithmetic Bash expands (`$((…))`) may fail, which skips the rest of the line: unless it's plain numbers and
 * variables that hold them, with no division, remainder, power, base, octal or expansion, it may (`$((1/0))`,
 * `$((08))`, `$((x))` with `x='1 +'`).
 */
function arithmeticMayFail(text: string, state: State): boolean {
  if (/[/%#$`\\'"[]|\*\*|0[xX]|(^|[^\w])0\d*[89]/.test(text)) return true;
  return (text.match(/[A-Za-z_]\w*/g) ?? []).some((name) => {
    const value = arithmeticLookup(state, name);
    if (value === undefined || (value.kind === 'dynamic' && value.numeric)) return false;
    return !(value.kind === 'static' && /^\s*[-+]?(0|[1-9]\d*)?\s*$/.test(value.value));
  });
}

/**
 * Whether a parameter expansion may fail as Bash expands it: a substring whose length may be negative past its start or
 * whose bounds may be bad arithmetic (`${x:1:-5}`), or an indirection through a value that may not be a name
 * (`${!x}` with `x='1 +'`).
 */
function expansionMayFail(node: Extract<WordPart, { type: 'ParameterExpansion' }>, state: State): boolean {
  const operation = node.operation;
  if (operation?.type === 'Slice')
    return !/^\s*-?\d+\s*$/.test(operation.offset.text) || (operation.length !== undefined && !/^\s*\d+\s*$/.test(operation.length.text));

  if (node.prefix !== '!' || operation?.type === 'Names' || node.index?.value === '@' || node.index?.value === '*') return false;
  const named = lookupIn(state)(node.parameter);
  return !(named?.kind === 'static' && /^([A-Za-z_]\w*|\d+)$/.test(named.value));
}

/** Whether GLOBIGNORE may be set to something, which turns `dotglob` on. */
function globIgnored(state: State): boolean {
  const value = state.vars.get('GLOBIGNORE');
  return value !== undefined && !(value.kind === 'static' && value.value === '');
}

/**
 * Whether `[ … ]` only tests what it's given, in a form whose words make no error that shows them: one word, a unary
 * test, or a string comparison, each maybe after `!`, with no word that may split. `test` leaves its last word in `$_`.
 */
function quietTest(argv: Arg[]): boolean {
  const word = (arg: Arg | undefined, pattern: RegExp) => arg?.kind === 'static' && pattern.test(arg.value);
  if (!word(argv[0], /^\[$/) || !word(argv.at(-1), /^\]$/)) return false;
  let words = argv.slice(1, -1);
  if (words.some((arg) => arg.kind === 'dynamic' && arg.split)) return false;
  if (word(words[0], /^!$/)) words = words.slice(1);
  if (words.length === 1) return true;
  if (words.length === 2) return word(words[0], /^-[a-zA-Z]$/);
  // Two values only known at run time compared show one to whoever picks the other (`[ "$T" = "$p$c" ]` in a loop).
  return words.length === 3 && word(words[1], /^(=|==|!=|<|>)$/) && (words[0]!.kind === 'static' || words[2]!.kind === 'static');
}

/**
 * Whether a `[[ ]]` shows what it tests: as a number (`-eq`), whose error prints it, copied to BASH_REMATCH (`=~`), or
 * compared with what's only known at run time, which a loop can step through a secret with (`[[ $T == "$p$c"* ]]`).
 */
function exposesTested(node: SyntaxNode): boolean {
  let found = false;
  const visit = (item: SyntaxNode) => {
    if (item.type === 'TestBinary' && /^(-(eq|ne|lt|le|gt|ge)|=~)$/.test(item.operator)) found = true;
    else if (item.type === 'TestBinary' && /^(==?|!=|<|>)$/.test(item.operator) && expands(item.left) && expands(item.right)) found = true;
    else if (item.type !== 'Script') forEachChild(item, visit);
  };
  visit(node);
  return found;
}

/** Whether a word holds an expansion: its value is only known at run time. */
function expands(word: { text: string }): boolean {
  return /[$`]/.test(word.text);
}

/** Files a redirection may name without touching the file system. */
const devices = /^\/dev\/(null|stdin|stdout|stderr|tty|fd\/\d+)$/;
/** The words a run adds after a command's own (`xargs` appends its input's). */
const appended = dynamicArg('…', 'stdin', true, '');

/**
 * Whether text between two commands ends a line, which starts a new parse unit for aliases: a backslash before the
 * newline continues it, outside a comment (where it's text).
 */
function newLine(between: string): boolean {
  return between
    .replaceAll(/#[^\n]*/g, '')
    .replaceAll('\\\n', '')
    .includes('\n');
}

/** Variables Bash sets as it starts over what the environment gave (`IFS` it ignores, `SHLVL` it counts up). */
const startupVariables = new Set(
  'IFS SHLVL BASH BASH_VERSION BASH_VERSINFO OPTERR OPTIND PS1 PS2 PS4 COMP_WORDBREAKS HOSTTYPE MACHTYPE OSTYPE HOSTNAME'.split(' '),
);

/** Statically analyses a Bash script: every program it may run, with what, and what the analysis couldn't follow. */
export function analyze(source: string, environment: Environment = {}): Analysis {
  const script = parse(source);
  const files = environment.fs ? new Probe(environment.fs) : undefined;
  // Only a POSIX absolute directory places the script: another (`C:/w/p`, `p`) is where it starts, unknown.
  const given = environment.cwd?.startsWith('/') ? environment.cwd : '.';
  const walk = (silent: boolean, everything?: Written, members?: Map<object, Written>): Walker => {
    const state: State = {
      // Bash sets some itself as it starts, whatever the environment held (`IFS`, `SHLVL` one more): those it doesn't say.
      vars: new Map(
        Object.entries(environment.env ?? {}).map(([name, value]): [string, Value] => [
          name,
          startupVariables.has(name) ? { kind: 'dynamic' } : { kind: 'static', value },
        ]),
      ),
      exported: new Set(Object.keys(environment.env ?? {})),
      // Those Bash makes read-only, whatever the environment held.
      frozen: new Map(bashReadonly.map((name): [string, Value] => [name, { kind: 'dynamic' }])),
      functions: new Map(),
      exportedFunctions: new Set(),
      aliases: new Map(),
      aliasesUnknown: false,
      // Bash starts in POSIX mode when it's in the environment.
      expandAliases: environment.env?.POSIXLY_CORRECT !== undefined,
      posix: environment.env?.POSIXLY_CORRECT !== undefined,
      hashed: new Map(),
      hashUnknown: false,
      refs: new Set(),
      secretVars: new Set(),
      inputs: new Map(),
      options: new Map(),
      maybeExported: new Set(),
      maybeExportedFunctions: new Set(),
      disabled: new Set(),
      maybeDisabled: new Set(),
      integers: new Set([...startingIntegers, ...startingMaybeIntegers]),
      maybeIntegers: new Set(startingMaybeIntegers),
      frames: [],
      cases: new Map(),
      cwd: given,
      failedCwd: undefined,
      entered: new Set(),
      later: new Map(),
    };
    const context: Context = {
      source,
      aliases: snapshot(state),
      expanding: [],
      settled: 0,
      nesting: [],
      via: [],
      depth: 0,
      calls: [],
      loops: [],
      externalOnly: false,
      writes: [],
      reads: [],
      silent,
      open: false,
      concurrent: false,
    };
    const walker = new Walker({ source, invocations: [], findings: [], needs: [] }, environment.maxDepth ?? 12, files, everything, members);
    walker.start = given === '.' ? given : (resolvePath('/', given) ?? given);
    walker.outputsRead = opensOutputs.test(source);
    walker.script(script, state, context);
    return walker;
  };
  // Code that runs alongside the rest may read what the script writes after it: a silent first walk finds all of that,
  // and what each command of a pipeline writes, for the others.
  const first = files ? walk(true) : undefined;
  const { analysis } = walk(false, first?.written, first?.members);
  const start = environment.cwd?.startsWith('/') ? resolvePath('/', environment.cwd) : undefined;
  if (start !== undefined) analysis.cwd = start;
  if (start !== undefined && files) analysis.realcwd = files.physical(start) ?? null;
  const home = environment.env?.HOME;
  if (home?.startsWith('/')) analysis.home = resolvePath('/', home) ?? home;
  if (home?.startsWith('/') && files) analysis.realhome = files.physical(resolvePath('/', home) ?? home) ?? null;
  if (files) analysis.needs = [...files.needs.values()];
  return analysis;
}

/** What the script may have written: files' contents, and paths where a symlink may now be. */
interface Written {
  contents: Changes;
  links: Changes;
  /** How git may have changed what an index records (`IndexWrites`). */
  index?: IndexWrites;
}

/**
 * How git may have changed what an index records: `adds` only as a plain `git add`, `git commit` or `git rm` does,
 * which records no repository at a path the work tree's `.gitignore` files ignore, and `any` otherwise.
 */
type IndexWrites = 'adds' | 'any';

/** The wider of two records of index writes. */
const widerIndex = (a: IndexWrites | undefined, b: IndexWrites | undefined): IndexWrites | undefined =>
  a === 'any' || b === 'any' ? 'any' : (a ?? b);

/**
 * What a program's writes change for a later read: nothing (`mkdir`, `touch` and `chmod` leave contents alone), files'
 * contents, or also where symlinks are (`ln`, `cp`, `mv`, `tar` and anything else).
 */
function writeKind(program: string): 'none' | 'contents' | 'links' {
  if (/^(mkdir|touch|chmod|chown|chgrp)$/.test(program)) return 'none';
  return /^(tee|truncate|dd|rm|rmdir|unlink|shred)$/.test(program) ? 'contents' : 'links';
}

/** Git subcommands (by canonical name) that may rewrite files in the work tree. */
const gitWritesTree =
  /^(checkout|switch|restore|reset|merge|rebase|cherry-pick|revert|pull|apply|am|mv|clean|submodule|filter-branch|gc|sparse-checkout|lfs|read-tree|checkout-index|merge-file|bisect( \S+)?|stash( (push|save|pop|apply|branch))?)$/;

/** What leaves the index's entries as they are (`status` only refreshes what it knows of the files). */
const gitKeepsIndex =
  /^(status|log|show|diff|blame|annotate|describe|rev-parse|rev-list|ls-files|ls-tree|ls-remote|show-ref|cat-file|shortlog|reflog|whatchanged|grep|merge-base|name-rev|count-objects|var|check-ignore|check-attr|for-each-ref|help|version|config|remote|fetch|push|branch|tag)$/;

/** What records no repository a `.gitignore` ignores, unless forced: `git rm -f` only removes. */
const gitAddsOnly = /^(add|stage|commit|rm)$/;

const commitHooks = 'pre-commit prepare-commit-msg commit-msg post-commit post-rewrite';
const mergeHooks = `pre-merge-commit post-merge pre-auto-gc ${commitHooks}`;
// With the apply backend (`--apply`, `--whitespace`, `rebase.backend`), each commit goes through `git am`'s hooks.
/** Config keys that name a file git reads by itself. */
const gitFileKeys = /^(blame\.ignorerevsfile|(fetch\.|receive\.)?fsck\.skiplist|commit\.template|mailmap\.file|core\.attributesfile)$/;
/** Files in a git directory that git reads on everyday commands and prints from in an error or a status line. */
const gitStateFiles = [
  'info/grafts',
  'shallow',
  'objects/info/alternates',
  'info/attributes',
  'info/exclude',
  'rebase-merge/head-name',
  'rebase-merge/git-rebase-todo',
  'rebase-merge/done',
  'rebase-merge/onto',
  'rebase-merge/orig-head',
  'rebase-merge/message',
  'rebase-apply/head-name',
  'sequencer/todo',
  'SQUASH_MSG',
  'BISECT_START',
  'MERGE_MSG',
];
const rebaseHooks = `pre-rebase post-checkout applypatch-msg pre-applypatch post-applypatch ${mergeHooks}`;
/** What any command runs that writes the index (`git status` does, refreshing it) or a ref. */
const writeHooks = 'post-index-change reference-transaction';
const otherHooks = `${rebaseHooks} applypatch-msg pre-applypatch post-applypatch pre-push pre-receive update proc-receive post-receive post-update push-to-checkout sendemail-validate fsmonitor-watchman p4-changelist p4-prepare-changelist p4-post-changelist p4-pre-submit`;

/**
 * The hooks a git command runs besides `writeHooks`, as git 2.55 runs them. `pre-auto-gc` is the `gc --auto` older
 * gits run after a command that adds objects.
 */
const gitHooks = new Map(
  Object.entries({
    commit: `${commitHooks} pre-auto-gc`,
    merge: mergeHooks,
    'rebase|pull': rebaseHooks,
    'cherry-pick|revert': commitHooks,
    am: 'applypatch-msg pre-applypatch post-applypatch pre-auto-gc',
    'checkout|switch|restore|stash branch': 'post-checkout',
    push: 'pre-push',
    'fetch|remote update|gc|maintenance': 'pre-auto-gc',
    'status|log|show|diff|blame|annotate|describe|rev-parse|rev-list|ls-files|ls-tree|ls-remote|show-ref|cat-file|shortlog|reflog|whatchanged|grep|merge-base|name-rev|count-objects|var|check-ignore|check-attr|for-each-ref|help|version|add|branch|tag|mv|rm|reset|stash|remote|config|update-ref|symbolic-ref|notes|clean':
      '',
  }).flatMap(([commands, hooks]) => commands.split('|').map((command) => [command, hooks] as const)),
);

/** Git's own commands (2.54), which an alias of the same name never replaces. */
const gitCommands = new Set(
  'add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file check-attr check-ignore check-mailmap check-ref-format checkout checkout--worker checkout-index cherry cherry-pick citool clean clone column commit commit-graph commit-tree config count-objects credential credential-cache credential-cache--daemon credential-store cvsexportcommit cvsimport cvsserver daemon describe diagnose diff diff-files diff-index diff-pairs diff-tree difftool difftool--helper fast-export fast-import fetch fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects fsmonitor--daemon gc get-tar-commit-id grep gui gui--askpass hash-object help history hook http-backend http-fetch http-push imap-send index-pack init init-db instaweb interpret-trailers last-modified log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-octopus merge-one-file merge-ours merge-recursive merge-recursive-ours merge-recursive-theirs merge-resolve merge-subtree merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes pack-objects pack-redundant pack-refs patch-id pickaxe prune prune-packed pull push quiltimport range-diff read-tree rebase receive-pack reflog refs remote remote-ext remote-fd remote-ftp remote-ftps remote-http remote-https repack replace replay repo request-pull rerere reset restore rev-list rev-parse revert rm send-email send-pack sh-i18n--envsubst shell shortlog show show-branch show-index show-ref sparse-checkout stage stash status stripspace submodule submodule--helper subtree svn switch symbolic-ref tag unpack-file unpack-objects update-index update-ref update-server-info upload-archive upload-archive--writer upload-pack var verify-commit verify-pack verify-tag version web--browse whatchanged worktree write-tree'.split(
    ' ',
  ),
);

/** Where git keeps its own programs, by how it's installed, and the `PATH` of a clean shell. */
const gitExecPaths = ['/usr/lib/git-core', '/usr/libexec/git-core', '/usr/local/libexec/git-core', '/opt/homebrew/libexec/git-core'];
const systemPath = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'];

/**
 * An alias's value as git splits it into words: at blanks, with quotes, and a backslash before a character taken as
 * it is outside single quotes. `undefined` for one git refuses (a quote left open, a backslash at the end).
 */
function splitGitAlias(value: string): string[] | undefined {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (quote === undefined && /[ \t\n\r\v\f]/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else if (quote === undefined && (c === "'" || c === '"')) {
      quote = c;
      word ??= '';
    } else if (c === quote) {
      quote = undefined;
    } else if (c === '\\' && quote !== "'") {
      if (++i >= value.length) return undefined;
      word = (word ?? '') + value[i]!;
    } else {
      word = (word ?? '') + c;
    }
  }
  if (quote !== undefined) return undefined;
  if (word !== undefined) words.push(word);
  return words;
}

/** The hooks a git command may run: every one, for a command `gitHooks` doesn't have (an alias, a plugin). */
function gitHooksOf(parsed: Parsed): string[] {
  const { subcommands, unknownSubcommand: unknown } = parsed;
  if (subcommands.length === 0 && !unknown) return [];
  // A first word the spec doesn't know is git's command of that name when it has one: an alias can't hide it.
  const words = !unknown ? subcommands : unknown.kind === 'static' && subcommands.length === 0 ? [unknown.value] : [];
  const hooks = gitHooks.get(words.join(' ')) ?? gitHooks.get(words[0] ?? '') ?? otherHooks;
  return `${writeHooks} ${hooks}`.trim().split(' ');
}

/**
 * Whether a program may write files the analysis can't name: one without a spec, one running code that isn't followed,
 * or one whose spec writes without saying where. Git's own writes are its work tree (`gitWritesTree`) and `.git`, but
 * a clone, a new worktree or an init lands somewhere else.
 */
function writesUnknown(program: string, parsed: Parsed, followed: boolean): boolean | 'project' {
  if (!specFor(program)) return true;
  const { effects } = parsed;
  if (effects.has('exec:arbitrary') || effects.has('exec:file')) return true;
  // Project code it doesn't follow (a test run, a build, a hook), and not code fetched as it runs (`npm install`).
  const project = effects.has('exec:project') && !followed && !effects.has('network');
  if (program === 'git') {
    const subcommands = parsed.subcommands.join(' ');
    if (/^(clone|init|worktree( (add|move|repair))?)$/.test(subcommands) || (!followed && gitWritesTree.test(subcommands))) return true;
  } else if ((effects.has('fs:write') || effects.has('fs:delete')) && parsed.writes.length === 0 && !specFor(program)?.edits) {
    // What project code writes without naming it (`cargo fmt`) is its own writing.
    return project ? 'project' : true;
  }
  if (project) return 'project';
  return effects.has('exec:project') && !followed;
}

/**
 * The scripts a command names more than one of: each name or glob `bun run --parallel|--sequential` is given, or what a
 * pnpm `/regex/` name matches. `undefined` for a command that names one; `null` when which isn't known, or words would be
 * appended to them.
 */
function chosenScripts(
  program: string,
  parsed: Parsed,
  given: Arg | undefined,
  scripts: Record<string, unknown>,
  appended: boolean,
): string[] | null | undefined {
  const names = Object.keys(scripts);
  if (program === 'bun' && parsed.subcommands[0] === 'run' && (parsed.options['--parallel'] || parsed.options['--sequential'])) {
    const chosen: string[] = [];
    for (const arg of parsed.positionals) {
      if (arg.kind !== 'static') return null;
      const glob = new RegExp(`^${escapeRegExp(arg.value).replaceAll('\\*', '.*')}$`, 's');
      chosen.push(...(arg.value.includes('*') ? names.filter((name) => glob.test(name)) : [arg.value]));
    }
    return chosen.every((name) => typeof scripts[name] === 'string') ? chosen : null;
  }
  const pattern = program === 'pnpm' && given?.kind === 'static' ? /^\/(.+)\/$/s.exec(given.value)?.[1] : undefined;
  if (pattern === undefined) return undefined;
  if (appended) return null;
  try {
    const regex = new RegExp(pattern);
    return names.filter((name) => regex.test(name));
  } catch {
    return null;
  }
}

/** Programs that run package.json scripts, by the options that run another package's scripts instead. */
const workspaces: Record<string, string[]> = {
  npm: ['--workspace', '--workspaces', '--include-workspace-root'],
  pnpm: ['--recursive', '--filter', '--filter-prod', '--workspace-root', '--global'],
  bun: ['--filter', '--workspaces'],
};
const packageManagers = new Set(Object.keys(workspaces));

/** The scripts npm's and pnpm's own commands run, in order. */
const lifecycleScripts: Record<string, string[]> = {
  pack: ['prepack', 'prepare', 'postpack'],
  publish: ['prepublishOnly', 'prepack', 'prepare', 'postpack', 'publish', 'postpublish'],
  version: ['preversion', 'version', 'postversion'],
};

/** How many times a loop body is walked looking for what it changes before the analysis gives up on it. */
const maxIterations = 32;

/** How many commands the analysis walks in all, so that no input costs more than this. */
const maxWork = 200_000;

class Walker {
  analysis: Analysis;
  maxDepth: number;
  /** Where the script starts: the project, whose code `exec:project` is. */
  start = '.';
  /** Commands walked so far, against `maxWork`. */
  work = 0;
  /** Each function definition once per alias table, so that a loop defining a function settles. */
  bodies = new Map<FunctionNode, Body[]>();
  /** Where each loop settles, by what held when it began (see `loop`). */
  settled = new Map<object, Map<string, Settled>>();
  ids = new Map<object, number>();
  /** What code that runs later left, by the code, whether it was walked silently, and the state it ran in. */
  ran = new Map<string, State>();
  /** Code that runs later being walked, which doesn't run again inside itself. */
  running = new Set<string>();
  /** What code that runs later emitted, which walking it in another state doesn't emit again. */
  emitted = new Set<string>();
  /** Invocations already recorded by one reading of code that's being walked again in another (bun's scripts). */
  again: Set<string> | undefined;
  /** Whether the config of a repository the git being followed takes holds a credential (`gitCredential`). */
  gitCredentials = false;
  /**
   * Where the code being walked may stop with an expansion error (`$((1/0))`, a read-only variable assigned): Bash then
   * skips the rest of its line, or of the `eval` or sourced file it's in. What the shell was there, for each.
   */
  aborts: State[] | undefined;
  files: Probe | undefined;
  /** Whether code walked may open the shell's output or errors for reading (`1<f`, `<>`): see `redirections`. */
  outputsRead = false;
  /**
   * What the script may have written so far, in the order of the walk. The filesystem is shared by every shell the
   * script starts, so this isn't part of a shell's state, and it only grows: a branch's writes count after it.
   */
  written: Written = { contents: new Changes(), links: new Changes() };
  /** How many times `written` grew, so code walked before a write is walked again after it. */
  writes = 0;
  /** Whether git may have rewritten the work tree, for project code run after it without a filesystem to follow. */
  rewritten = false;
  /** Where the script copied or moved a directory that holds secrets, or may: the copy holds them under another name. */
  secretTrees = new Set<string>();
  /** Code in strings by its text: walked again, it defines the same functions, so what it does settles. */
  scripts = new Map<string, ParsedScript>();
  /** What the whole script may write, for code that runs alongside the rest. */
  everything: Written | undefined;
  /** What each command of a pipeline may write, by its node: recorded by the first walk, read by the second. */
  members: Map<object, Written>;
  /** Where writes are recorded besides `written`: the pipeline commands being walked. */
  trackers: Written[] = [];

  constructor(analysis: Analysis, maxDepth: number, files?: Probe, everything?: Written, members?: Map<object, Written>) {
    this.analysis = analysis;
    this.maxDepth = maxDepth;
    this.files = files;
    this.everything = everything;
    this.members = members ?? new Map();
  }

  /** `written` and the pipeline commands' records it's walking. */
  get recorded(): Written[] {
    return [this.written, ...this.trackers];
  }

  /**
   * `writes` happen: `kind` is what they change for a later read (see `writeKind`), and `repository` whether they may
   * make a repository nested in a work tree.
   */
  wrote(writes: Arg[], call: Call, kind: 'none' | 'contents' | 'links', repository = true): void {
    if (!this.files || kind === 'none' || writes.length === 0) return;
    this.writes++;
    const sets = this.recorded.flatMap((written) => (kind === 'links' ? [written.contents, written.links] : [written.contents]));
    for (const arg of writes) {
      const path = arg.kind === 'static' ? resolvePath(call.cwd, arg.value, call.home) : undefined;
      // Through a symlink that's already there, a write lands somewhere else, and so does a `..` after one.
      const opened = arg.kind === 'static' ? this.openedPath(call.cwd, arg.value, call.home) : undefined;
      const real = opened?.startsWith('/') ? this.files.physical(opened) : undefined;
      for (const changes of sets) {
        changes.add(path, repository);
        changes.add(opened, repository);
        changes.add(real, repository);
      }
    }
  }

  /**
   * A write that lands where git reads config or hooks from under another name than `.git`, which a rule on `.git`
   * doesn't match: a git directory a `.git` file names, a worktree's, a bare repository (a directory above the file
   * holding a `HEAD`), a file the repository's config includes, or the directory `.git/hooks` is a link to.
   */
  gitWrites(writes: Arg[], ctx: Context, call: Call): void {
    const files = this.files;
    if (!files || call.cwd === undefined) return;
    let family: Set<string> | undefined;
    let hooks: string[] | undefined;
    for (const arg of writes) {
      if (arg.kind !== 'static') continue;
      const path = this.openedPath(call.cwd, arg.value, call.home) ?? resolvePath(call.cwd, arg.value, call.home);
      if (path === undefined || !path.startsWith('/') || /(^|\/)\.git(\/|$)|^\/(dev|proc|sys)(\/|$)/.test(path)) continue;
      const found = (what: string) =>
        this.finding(ctx, 'exec-config', `\`${arg.value}\` is ${what}, where git reads config and hooks`, call.span);
      // Git reads what's really there: the path as written, and where its symlinks lead.
      const real = files.physical(path);
      const paths = typeof real === 'string' && real !== path ? [path, real] : [path];
      family ??= this.gitConfigFamily(call.cwd, call);
      if (paths.some((each) => family!.has(each))) {
        found("a file the repository's config includes");
        continue;
      }
      hooks ??= this.gitDirectories(call.cwd, call).flatMap((dir) => {
        const linked = files.physical(`${dir}/hooks`);
        const home = files.physical(dir);
        return typeof linked === 'string' && linked !== `${home === '/' ? '' : home}/hooks` ? [linked] : [];
      });
      if (hooks.some((dir) => paths.some((each) => each === dir || each.startsWith(`${dir}/`)))) {
        found("in the directory a git directory's `hooks` links to");
        continue;
      }
      if (paths.some((each) => this.inGitDirectory(each, found, ctx, call))) continue;
    }
  }

  /** Whether a directory above `path` holds a `HEAD` git takes, or may: a finding either way. */
  inGitDirectory(path: string, found: (what: string) => void, ctx: Context, call: Call): boolean {
    const files = this.files!;
    let dir = path;
    for (let depth = 0; depth < 6; depth++) {
      dir = dir.slice(0, dir.lastIndexOf('/'));
      if (dir === '') return false;
      const head = files.readFile(`${dir}/HEAD`);
      // A `HEAD` that is a symlink to a branch not there yet, or packed, has no text and no real path.
      const dangling = head === null && files.links && files.realpath(`${dir}/HEAD`) === undefined;
      if (head === undefined || dangling) {
        this.finding(ctx, 'unknown-file', `Whether \`${dir}\` is a git directory isn't known`, call.span);
        return true;
      }
      if (head !== null && gitHead.test(head)) {
        found(`in the git directory \`${dir}\``);
        return true;
      }
    }
    return false;
  }

  /**
   * A program writes files no one can name: from here on, every file and real path is unknown. With `project`, only
   * project code the analysis trusts does (see `Changes.project`).
   */
  wroteAnything(project = false): void {
    if (!this.files) return;
    this.writes++;
    for (const written of this.recorded) {
      for (const changes of [written.contents, written.links]) {
        if (project) changes.project = true;
        else changes.add(undefined);
      }
    }
  }

  /** A program rewrites files whose names match `pattern`, wherever they are, and puts no symlinks anywhere. */
  wrotePattern(pattern: RegExp): void {
    if (!this.files) return;
    this.writes++;
    for (const written of this.recorded) written.contents.addPattern(pattern);
  }

  /**
   * Git rewrites the work tree at `root`, files and symlinks, but not its `.git` (`git`). Whatever it checks out, from
   * a branch, a commit, a patch, or even `HEAD`, the index or a stash, may hold anything: an earlier command may have
   * committed, staged or stashed it.
   */
  wroteTree(root: string, git: string): void {
    if (!this.files) return;
    if (!root.startsWith('/')) return this.wroteAnything();
    this.writes++;
    const real = this.files.physical(root);
    const realGit = this.files.physical(git);
    for (const written of this.recorded) {
      for (const changes of [written.contents, written.links]) {
        changes.addTree(root, git);
        if (real === undefined || realGit === undefined) changes.add(undefined);
        else changes.addTree(real, realGit);
      }
    }
  }

  /**
   * Whether the script may have changed `path` before now: its contents, or (`links`) a symlink on its way.
   * `'project'` when only project code it trusts but doesn't follow may have.
   */
  changed(path: string, ctx: Context, kind: 'contents' | 'links'): boolean | 'project' {
    const sets = [
      this.written[kind],
      ...(ctx.concurrent && this.everything ? [this.everything[kind]] : []),
      ...(ctx.alongside ?? []).map((written) => written[kind]),
    ];
    const named = sets.filter((changes) => changes.named);
    const real = path.startsWith('/') ? this.files?.physical(path) : undefined;
    if (named.length > 0 && (real === undefined || named.some((changes) => changes.covers(path) || changes.covers(real)))) return true;
    return sets.some((changes) => changes.project) ? 'project' : false;
  }

  /** How git may have changed what an index records before now, or alongside, as `changed` reads files. */
  indexWrites(ctx: Context): IndexWrites | undefined {
    const all = [this.written, ...(ctx.concurrent && this.everything ? [this.everything] : []), ...(ctx.alongside ?? [])];
    return all.reduce<IndexWrites | undefined>((wider, written) => widerIndex(wider, written.index), undefined);
  }

  /**
   * Whether the script may have written anything under the directory `dir` before now, but in `except` (a `.git`
   * inside it): what a listing shows may then have changed. `'project'` when only project code may have.
   */
  reached(dir: string, except: string, ctx: Context): boolean | 'project' {
    const all = [this.written, ...(ctx.concurrent && this.everything ? [this.everything] : []), ...(ctx.alongside ?? [])];
    const real = dir.startsWith('/') ? this.files?.physical(dir) : undefined;
    // What can make directories or symlinks (`cp -r`, `mv`, `tar`) may make a repository anywhere; a file's contents
    // only in a `.git`.
    const reaches = (changes: Changes, dotGit: boolean) =>
      changes.reaches(dir, except, dotGit) || (real !== undefined && changes.reaches(real, except, dotGit));
    if (all.some((written) => reaches(written.links, false) || reaches(written.contents, true))) return true;
    return all.some((written) => written.contents.project) ? 'project' : false;
  }

  /** A finding for a file the script may have changed before git or a package manager reads it. */
  changedFinding(path: string, changed: true | 'project', ctx: Context, call: Call, looked = false): void {
    const when = looked ? "before it's looked for" : "before it's read";
    if (changed === 'project') this.finding(ctx, 'project-file', `\`${path}\` may be changed by project code ${when}`, call.span);
    else this.finding(ctx, 'unknown-file', `\`${path}\` may be changed by the script ${when}`, call.span);
  }

  /** A file the command reads (Git config, a hook): its text, or `undefined` when it's absent or not known (a finding). */
  /**
   * Whether `git checkout WORD`, from `cwd`, may take WORD as a path: something of that name is there (or may be), and
   * no branch, tag, remote branch or ref in the repository found from `cwd` has it (or one may not). Only with files.
   */
  checksOutPath(word: string, cwd: string | undefined, call: Call, guess: boolean): boolean {
    const files = this.files;
    // With none, a word that ends as a file's name does (`README.md`, `src/main.ts`) may be one.
    if (!files) return /\.[A-Za-z]\w{0,7}$/.test(word);
    const path = resolvePath(cwd, word, call.home);
    if (path === undefined) return true;
    const there = files.realpath(path);
    if (there === null) return false;
    if (there === undefined) return true;
    for (let dir: string | undefined = cwd ?? '.', depth = 0; dir !== undefined && depth < 16; depth++) {
      const git = dir === '.' ? '.git' : `${dir}/.git`;
      const head = files.readFile(`${git}/HEAD`);
      if (head === undefined) return true;
      if (head === null) {
        // A `.git` file points elsewhere: what refs that repository has isn't read here.
        if (files.readFile(git) !== null) return true;
        const parent = resolvePath(dir, '..');
        dir = parent === dir || parent === undefined || dir === '.' ? undefined : parent;
        continue;
      }
      const config = files.readFile(`${git}/config`);
      const packed = files.readFile(`${git}/packed-refs`);
      if (config === undefined || packed === undefined) return true;
      const remotes = [...(config ?? '').matchAll(/^\s*\[\s*remote\s+"([^"]*)"\s*\]/gm)].map((match) => match[1]!);
      // A remote's branch counts only while git guesses (`--no-guess`, `checkout.guess`).
      const guessed = guess && !/^\s*guess\s*=/im.test(config ?? '') ? remotes.map((remote) => `refs/remotes/${remote}/${word}`) : [];
      const refs = [`refs/${word}`, `refs/heads/${word}`, `refs/tags/${word}`, `refs/remotes/${word}`, ...guessed];
      const packedRefs = new Set((packed ?? '').split('\n').map((line) => line.split(' ')[1]));
      if (refs.some((ref) => packedRefs.has(ref) || files.readFile(`${git}/${ref}`) !== null)) return false;
      // A file of that name in the git directory is a ref only when it holds one (`ORIG_HEAD`): `config` and `index` don't.
      const own = files.readFile(`${git}/${word}`);
      return own !== undefined && !(own !== null && /^([0-9a-f]{40,64}|ref: \S.*)\s*$/.test(own));
    }
    return true;
  }

  read(path: string, ctx: Context, call: Call): string | undefined {
    // A `~` with HOME unknown (`include.path = ~/x`) is no file the analysis can ask for.
    if (path.startsWith('~')) {
      this.finding(ctx, 'unknown-file', `Where \`${path}\` is isn't known`, call.span);
      return undefined;
    }
    const text = this.files!.readFile(path);
    const changed = this.changed(path, ctx, 'contents');
    if (changed !== false) this.changedFinding(path, changed, ctx, call);
    // What project code may have written in its place is its own: what was there is walked as well.
    if (changed === true) return undefined;
    if (text === undefined) this.finding(ctx, 'unknown-file', `What \`${path}\` holds isn't known`, call.span);
    return text ?? undefined;
  }

  /**
   * `path` from `base` as the kernel finds it, for a program that opens it as given (git's `core.hooksPath`): a `..`
   * after a symlink leads up from where the symlink does. `undefined` where that isn't known.
   */
  openedPath(base: string | undefined, path: string, home?: string): string | undefined {
    if (!this.files || !path.split('/').includes('..')) return resolvePath(base, path, home);
    const tilde = /^~(\/|$)/.test(path);
    const full = path.startsWith('/')
      ? path
      : /^~\+(\/|$)/.test(path)
        ? base === undefined
          ? undefined
          : base + path.slice(2)
        : tilde
          ? home === undefined
            ? undefined
            : home + path.slice(1)
          : base === undefined
            ? undefined
            : `${base}/${path}`;
    if (!full?.startsWith('/')) return undefined;
    let current = '';
    for (const step of full.split('/')) {
      if (step === '' || step === '.') continue;
      if (step !== '..') {
        current += `/${step}`;
        continue;
      }
      const real = this.files.physical(current || '/');
      if (real === undefined) return undefined;
      current = real.slice(0, real.lastIndexOf('/'));
    }
    return current || '/';
  }

  /**
   * A glob from `base` as Bash's listings find it: a `..` before its first wildcard leads up from where a symlink
   * does (`../*.cfg` from a directory that is one). `undefined` where that isn't known.
   */
  openedPattern(base: string, pattern: string, home?: string): string | undefined {
    const parts = pattern.split('/');
    const wild = parts.findIndex((part) => /[*?[\\]/.test(part));
    if (wild <= 0) return resolvePath(base, pattern, home);
    const dir = this.openedPath(base, parts.slice(0, wild).join('/') || '/', home);
    return dir === undefined ? undefined : resolvePath(undefined, `${dir}/${parts.slice(wild).join('/')}`);
  }

  /** Where each static path in `args` really is, by its resolved absolute path (see `Invocation.realpaths`). */
  realpaths(args: Arg[], ctx: Context, call: Call, unsure?: Set<string>): Record<string, string | null> {
    const realpaths: Record<string, string | null> = {};
    if (!call.cwd?.startsWith('/')) return realpaths;
    for (const arg of args) {
      const resolved = arg.kind === 'static' ? resolvePath(call.cwd, arg.value, call.home) : undefined;
      if (!resolved?.startsWith('/')) continue;
      // A `..` after a symlink leads up from where the symlink does (`link/../x`), not back to where it is.
      const opened = this.openedPath(call.cwd, (arg as Extract<Arg, { kind: 'static' }>).value, call.home);
      // A symlink project code may have put on the way is no more than what it could write itself.
      const changed = opened === undefined || this.changed(resolved, ctx, 'links') === true || this.changed(opened, ctx, 'links') === true;
      const physical = changed ? undefined : this.files!.physical(opened);
      // Where it really is may be anywhere: a symlink the script may have put there (a checkout brings them in), or an
      // answer the filesystem didn't give. A write there may be to anywhere (`null`), and a read of a secret.
      if (changed || physical === undefined) unsure?.add(resolved);
      const real = physical ?? null;
      // Two words resolving alike may lead to different places: then neither is known.
      realpaths[resolved] = Object.hasOwn(realpaths, resolved) && realpaths[resolved] !== real ? null : real;
    }
    return realpaths;
  }

  /**
   * Code Bash parses as it runs (a script, `eval`, `bash -c`, a substitution): each line is parsed with the aliases
   * defined when it begins. `first` is the alias table for the first line when it continues one (an alias's text), or
   * for every line when it was all parsed at once (`whole`).
   */
  script(script: ParsedScript, state: State, ctx: Context, first?: Aliases, whole = false): void {
    for (const error of script.errors ?? []) this.finding(ctx, 'parse-error', `Parse error: ${error.message}`, [error.pos, error.pos]);
    this.carriageReturn(ctx.source, ctx);
    this.joinedOperator(ctx.source, ctx);
    // Bash keeps a backslash that ends the code, or drops it after a quoted string over several lines.
    if (!first && /(?<!\\)(?:\\\\)*\\$/.test(ctx.source)) {
      const end = ctx.source.length;
      this.finding(ctx, 'parse-error', 'A backslash at the end of the code, which Bash may keep or drop', this.span(ctx, end - 1, end));
    }
    // An alias's text leaves out a here-document's body, which is after the command.
    if (!first && unclosed(script)) this.finding(ctx, 'parse-error', 'A here-document is never closed', this.span(ctx, 0, 0));
    // An alias's text is the rest of its line: an error in it skips what follows the alias too. Other code is Bash's own
    // to read (a script, `eval`, a sourced file, a trap), where an error skips the rest of the line, and maybe the rest.
    const outer = this.aborts;
    const owned = !first || outer === undefined;
    const aborts: State[] = owned ? [] : outer;
    this.aborts = aborts;
    // What's left after a line (or the code) may be what it was where an error skipped the rest: any of those.
    const skipped = () => {
      if (aborts.length > 0) settle(state, [clone(state), ...aborts]);
    };
    try {
      this.statements(script, state, ctx, first, whole, skipped);
    } finally {
      // Skipped past the end of the alias's text, the rest of its line is the code around it, which settles them.
      if (owned) skipped();
      this.aborts = outer;
    }
  }

  /** The statements of `script`, each line read with the aliases it begins with (see `script`). */
  statements(script: ParsedScript, state: State, ctx: Context, first: Aliases | undefined, whole: boolean, skipped: () => void): void {
    let unit = first ? { aliases: first, expanding: ctx.expanding, settled: ctx.settled } : undefined;
    let previous: number | undefined;
    for (const statement of script.commands) {
      const line = previous !== undefined && newLine(ctx.source.slice(previous, statement.pos));
      if (line) skipped();
      if (!unit || (!whole && line)) {
        const aliases = snapshot(state, ctx.late);
        // A line of an alias's text was read word by word with the aliases of the line it's in: Bash reads it after the
        // lines before have run, which may change them. An alias Bash is still reading isn't expanded again on its
        // next line.
        let settled = unit !== undefined && first !== undefined && statement.pos < unit.settled;
        if (settled && !sameAliases(aliases, unit!.aliases)) {
          const span = this.span(ctx, statement.pos, statement.end);
          this.finding(ctx, 'unknown-alias', "A line of an alias's text changes the aliases its next lines are read with", span);
          settled = false;
        }
        unit = { aliases: settled ? unit!.aliases : aliases, expanding: first ? ctx.expanding : [], settled: settled ? unit!.settled : 0 };
      }
      this.between(state, ctx);
      const shell = statement.background ? clone(state) : state;
      this.node(statement.command, shell, { ...ctx, ...unit, ...(statement.background ? { concurrent: true } : {}) });
      this.between(shell, ctx);
      previous = statement.end;
    }
  }

  list(statements: readonly Statement[], state: State, ctx: Context): void {
    for (const statement of statements) {
      this.between(state, ctx);
      const shell = statement.background ? clone(state) : state;
      this.node(statement.command, shell, statement.background ? { ...ctx, concurrent: true } : ctx);
      this.between(shell, ctx);
    }
  }

  /**
   * One command of a pipeline. The others run while it does, and the pipeline ends before the next command starts, so
   * what it reads may be changed by what the others write, never by its own later writes. The first walk records what
   * each writes; without that record (code parsed from a string), or in code already alongside the rest, it's
   * everything the script writes.
   */
  member(commands: readonly CommandNode[], command: CommandNode, shell: State, ctx: Context): void {
    const others = commands.filter((other) => other !== command).map((other) => this.members.get(other));
    const known = !ctx.concurrent && this.everything !== undefined && others.every((other) => other !== undefined);
    const record: Written = { contents: new Changes(), links: new Changes() };
    this.trackers.push(record);
    try {
      this.node(command, shell, known ? { ...ctx, alongside: [...(ctx.alongside ?? []), ...others] } : { ...ctx, concurrent: true });
    } finally {
      this.trackers.pop();
    }
    if (this.everything !== undefined) return;
    const recorded = this.members.get(command);
    if (!recorded) return void this.members.set(command, record);
    for (const kind of ['contents', 'links'] as const) recorded[kind].merge(record[kind]);
    recorded.index = widerIndex(recorded.index, record.index);
  }

  node(node: PipelineNode | AndOr | CommandNode | CompoundList, state: State, ctx: Context): void {
    if (++this.work > maxWork) {
      // Recorded even in a silent walk: what follows isn't walked at all.
      this.alarm('The script is too large for the analysis to follow', [0, this.analysis.source.length]);
      return;
    }
    // Nothing reads the last command's status here: a `cd` before may or may not have changed directory.
    decided(state, 'either');
    switch (node.type) {
      case 'CompoundList':
        return this.list(node.commands, state, ctx);
      case 'AndOr': {
        const [first, ...rest] = node.commands;
        if (first) this.node(first, state, ctx);
        for (const [i, command] of rest.entries()) {
          this.between(state, ctx);
          const and = node.operators[i] === '&&';
          const branch = clone(state);
          decided(branch, and ? 'success' : 'failure');
          this.node(command, branch, ctx);
          // Skipped, the list's status is the one that skipped it: where the shell is on the other status never
          // happens there, so it takes the branch's.
          decided(state, and ? 'failure' : 'success');
          if (and) [state.failedCwd, state.cwd] = [{ cwd: state.cwd }, branch.cwd];
          else state.failedCwd = { cwd: (branch.failedCwd ?? branch).cwd };
          join(state, branch);
        }
        return;
      }
      case 'Pipeline': {
        const together = node.commands.length > 1;
        // With lastpipe and no job control, the last command runs in the shell itself: what it changes stays.
        const lastpipe =
          option(state, 'lastpipe') === false || option(state, 'monitor') === true
            ? false
            : option(state, 'lastpipe') && option(state, 'monitor') === false
              ? true
              : undefined;
        for (const [i, command] of node.commands.entries()) {
          const shell = together ? clone(state) : state;
          // What it writes into the pipe reaches the output only through programs that copy it whole (`| cat`, `| head`).
          const after = node.commands.slice(i + 1);
          const piped = after.length > 0 && !after.some(teesToOutput) && !after.every(copiesThrough);
          if (together) this.member(node.commands, command, shell, piped ? { ...ctx, captured: true } : ctx);
          else this.node(command, shell, ctx);
          if (!together) continue;
          this.between(shell, ctx);
          if (i < node.commands.length - 1 || lastpipe === false) continue;
          if (lastpipe) Object.assign(state, shell);
          else join(state, shell);
        }
        // With pipefail, another command's failure may be the status.
        if (together) decided(state, 'either');
        if (node.prefixes.filter((prefix) => prefix.type === 'Negation').length % 2 === 1 && state.failedCwd)
          [state.cwd, state.failedCwd.cwd] = [state.failedCwd.cwd, state.cwd];
        return;
      }
      case 'Command':
        return this.simple(node, state, ctx);
      case 'If': {
        this.list(node.clause.commands, state, ctx);
        const then = (list: CompoundList) => (s: State, c: Context) => {
          decided(s, 'success');
          this.list(list.commands, s, c);
        };
        const outcomes = [this.branch(state, ctx, then(node.then))];
        // Each elif's clause, and the else, run after every clause before failed, with what those changed.
        const failed = clone(state);
        decided(failed, 'failure');
        for (const elif of node.elif) {
          this.list(elif.clause.commands, failed, ctx);
          outcomes.push(this.branch(failed, ctx, then(elif.then)));
          decided(failed, 'failure');
        }
        if (node.else) this.list(node.else.commands, failed, ctx);
        return settle(state, [...outcomes, failed]);
      }
      case 'For':
      case 'Select': {
        this.substitutions(node.wordlist ?? [], state, ctx);
        this.secretsIn(node.wordlist ?? [], state, ctx, node);
        if (this.expandsSecret(node.wordlist ?? [], state)) state.secretVars.add(node.name.value);
        else state.secretVars.delete(node.name.value);
        const values = (node.wordlist ?? []).flatMap((word) => resolveWord(word, lookupIn(state)));
        const only = values.length === 1 ? values[0] : undefined;
        // `select` sets the variable to what's chosen, which is nothing for a bad answer, and REPLY to the answer.
        // Files a static glob matched, none a secret's, aren't a secret's name read from input.
        const files =
          node.type === 'For' &&
          values.length > 0 &&
          values.every((arg) =>
            arg.kind === 'static'
              ? !secretFile(arg.value) && !heldDirectory(arg.value, state)
              : arg.reason === 'glob' &&
                !globSecret(arg, globIgnored(state) || option(state, 'dotglob') !== false) &&
                secretDirectories(arg.pattern ?? arg.text, true).length === 0,
          );
        const value: Value =
          only?.kind === 'static' && node.type === 'For' && node.wordlist?.length === 1
            ? tildeExpanded({ kind: 'static', value: only.value }, node.wordlist[0]!.text, state, false)
            : { kind: 'dynamic', ...(files ? { files: true } : {}) };
        const call = this.at(ctx, state, node);
        state.vars.set(node.name.value, this.assigned(node.name.value, value, state, ctx, call, true));
        if (node.type === 'Select') state.vars.set('REPLY', this.assigned('REPLY', { kind: 'dynamic' }, state, ctx, call, true));
        return this.loop(state, ctx, node, (s, c) => this.list(node.body.commands, s, c));
      }
      case 'ArithmeticFor':
        this.secretsIn(
          [node.initialize, node.test, node.update].filter((expression) => !!expression),
          state,
          ctx,
          node,
        );
        if (node.initialize) this.arithmetic(node.initialize, state, ctx);
        if (node.test) this.arithmetic(node.test, state, ctx);
        // The update and the test run again after each pass, with what the body changed.
        return this.loop(state, ctx, node, (s, c) => {
          this.list(node.body.commands, s, c);
          for (const expression of [node.update, node.test]) if (expression) this.arithmetic(expression, s, c);
        });
      case 'While': {
        this.loop(state, ctx, node, (s, c) => this.list([...node.clause.commands, ...node.body.commands], s, c));
        // It ends right after a clause that stops it, with what that clause changed (`while x=rm; false`).
        const silent = { ...ctx, silent: true };
        return join(
          state,
          this.branch(state, silent, (s, c) => this.list(node.clause.commands, s, c)),
        );
      }
      case 'Case': {
        this.substitutions([node.word, ...node.items.flatMap((item) => item.pattern)], state, ctx);
        // Matched against a pattern only known at run time, which a loop can step through a secret with, it shows it.
        const patterns = node.items.flatMap((item) => item.pattern);
        this.secretsIn([node.word, ...patterns], state, ctx, node, !patterns.some(expands));
        // An arm ending in ;& runs the next one too, and one ending in ;;& tests the patterns after it until one
        // matches: either way, what it changed holds there.
        const outcomes = [clone(state)];
        let testing: State | undefined;
        let falling: State | undefined;
        for (const item of node.items) {
          const start = clone(state);
          for (const carried of [testing, falling]) if (carried) join(start, carried);
          const end = this.branch(start, ctx, (s, c) => this.list(item.body.commands, s, c));
          outcomes.push(end);
          if (item.terminator === ';;&') testing = testing ? (join(testing, end), testing) : clone(end);
          falling = item.terminator === ';&' ? end : undefined;
        }
        return settle(state, outcomes);
      }
      case 'Subshell':
        return this.list(node.body.commands, clone(state), ctx);
      case 'BraceGroup':
        return this.list(node.body.commands, state, ctx);
      case 'TestCommand':
        // A number (`-eq`) is evaluated as arithmetic, whose error shows the value, and `=~` copies it to BASH_REMATCH.
        this.secretsIn([node], state, ctx, node, !exposesTested(node));
        return this.substitutions([node], state, ctx);
      case 'ArithmeticCommand':
        if (node.expression) this.secretsIn([node.expression], state, ctx, node);
        if (node.expression) this.arithmetic(node.expression, state, ctx);
        return;
      case 'Redirected': {
        this.substitutions(node.redirects, state, ctx);
        const files = redirections(node.redirects, lookupIn(state), this.outputsRead);
        // Bash opens the files before it runs what's in the group, and runs none of it when one can't be opened.
        const call = { ...this.at(ctx, state, node), writes: files.writes, reads: files.reads };
        this.gitWrites(files.writes, ctx, call);
        this.wrote(files.writes, call, 'contents');
        const inner = {
          ...ctx,
          writes: [...ctx.writes, ...files.writes],
          reads: [...ctx.reads, ...files.reads],
          captured: captures(ctx, node.redirects),
        };
        if (files.writes.length === 0 && files.reads.length === 0) return this.node(node.command, state, inner);
        // Opened even when nothing in the group runs (`case a in b) ;; esac >f`, `(( 0 )) >f`), as `>f` alone is.
        this.emit(ctx, call, ':', 'builtin', [{ kind: 'static', value: ':' }], emptyParsed());
        return settle(state, [clone(state), this.branch(state, inner, (s, c) => this.node(node.command, s, c))]);
      }
      case 'Function': {
        // Bash refuses a name with quotes, escapes or expansions in it.
        if (!plain(node.name) || node.name.value.includes('$')) return;
        const define = (s: State, name: string) => {
          s.functions.set(name, { bodies: [this.body(node, ctx)], maybeUndefined: false });
          exportAll(s, name, s.exportedFunctions, s.maybeExportedFunctions);
          if (s.exportedFunctions.has(name) || s.maybeExportedFunctions.has(name))
            this.exportedFunction(name, ctx, this.span(ctx, node.pos, node.end));
        };
        // The name of `name()` (not `function name`) is a command word, which an alias replaces: `alias rm=zz; rm() …`
        // defines `zz`.
        const { table, unknown, expand } = ctx.aliases;
        const name = node.name.value;
        const bare = node.pos === node.name.pos && expand !== false;
        const alias = bare ? table.get(name) : undefined;
        const span = this.at(ctx, state, node).span;
        if (bare && unknown && !alias) this.finding(ctx, 'unknown-alias', `\`${name}\` may be an alias defined at run time`, span);
        if (!alias || node.name.pos < ctx.settled || active(ctx, node.name.pos).includes(name)) return define(state, name);
        const renamed = alias.value?.replace(/[ \t]+$/, '');
        if (renamed === undefined || !/^[\w.:+@%^,/-]+$/.test(renamed)) {
          this.finding(ctx, 'unknown-alias', `\`${name}\` is an alias, which makes this definition something else`, span);
          return;
        }
        if (expand && !alias.maybe) return define(state, renamed);
        return settle(state, [this.branch(state, ctx, (s) => define(s, renamed)), this.branch(state, ctx, (s) => define(s, name))]);
      }
      case 'Coproc': {
        this.node(node.body, clone(state), { ...ctx, concurrent: true });
        // The shell gets the coprocess's descriptors in NAME and its process ID in NAME_PID.
        const name = node.name?.value ?? 'COPROC';
        const call = this.at(ctx, state, node);
        for (const variable of [name, `${name}_PID`])
          state.vars.set(variable, this.assigned(variable, { kind: 'dynamic', numeric: true }, state, ctx, call, true));
        return;
      }
      default: {
        // A node this version doesn't know (a newer parser): what it runs can't be followed.
        const unknown = node satisfies never as { type: string; pos: number; end: number };
        this.finding(ctx, 'unknown-syntax', `Syntax the analysis doesn't know: ${unknown.type}`, this.span(ctx, unknown.pos, unknown.end));
      }
    }
  }

  /** Runs `walk` on a copy of `state`, for one way through a conditional. */
  branch(state: State, ctx: Context, walk: (state: State, ctx: Context) => void): State {
    const copy = clone(state);
    walk(copy, ctx);
    return copy;
  }

  /**
   * A loop body: walked silently until it changes nothing more (what it changes counts as dynamic), then once for real
   * from there. The loop may run any number of times, so what holds after it is joined with what held before.
   *
   * Where the loop settles is remembered by what held when it began: an outer loop walks an inner one each time it goes
   * round, mostly from the same few states, and walking it again each time would cost exponentially in the depth.
   */
  loop(state: State, ctx: Context, node: { pos: number; end: number }, walk: (state: State, ctx: Context) => void): void {
    const memo = this.settled.get(node) ?? new Map<string, Settled>();
    this.settled.set(node, memo);
    const key = this.key(state, ctx);
    const known = memo.get(key);
    // A jump past this loop (`break 2`, `return`) leaves its state outside: a settled loop isn't walked again, so the
    // ones its walks left are left again.
    const outside = [...ctx.loops.flatMap((jumps) => [jumps.breaks, jumps.continues]), ...(ctx.returns ? [ctx.returns] : [])];
    const breaks: State[] = [];
    const once = (s: State, c: Context) => {
      const jumps: Jumps = { breaks: [], continues: [] };
      walk(s, { ...c, loops: [...c.loops, jumps] });
      for (const other of jumps.continues) join(s, other);
      breaks.push(...jumps.breaks);
    };
    if (known) {
      Object.assign(state, clone(known.state));
      outside.forEach((list, i) => list.push(...known.escapes[i]!.map(clone)));
    } else {
      const before = outside.map((list) => list.length);
      for (let i = 0; ; i++) {
        const next = clone(state);
        join(next, this.branch(state, { ...ctx, silent: true }, once));
        for (const other of breaks.splice(0)) join(next, other);
        if (equal(next, state)) break;
        Object.assign(state, next);
        if (i === maxIterations) {
          this.alarm('A loop changes more than the analysis follows', this.span(ctx, node.pos, node.end));
          break;
        }
      }
      memo.set(key, { state: clone(state), escapes: outside.map((list, i) => list.slice(before[i]).map(clone)) });
    }
    // Settled, a silent walk has nothing more to learn: one more would only double the cost at every level.
    if (ctx.silent) return;
    join(state, this.branch(state, ctx, once));
    for (const other of breaks.splice(0)) join(state, other);
  }

  /** What a silent walk's outcome depends on: the state, and the parts of the context that change what it does. */
  key(state: State, ctx: Context): string {
    return JSON.stringify([
      this.stateKey(state),
      ctx.depth,
      ctx.externalOnly,
      ctx.calls.map((node) => this.id(node)),
      ctx.loops.length,
      ctx.returns !== undefined,
      aliasesKey(ctx.aliases.table),
      ctx.aliases.unknown,
      ctx.aliases.expand ?? null,
      ctx.expanding,
      ctx.settled,
    ]);
  }

  stateKey(state: State): string {
    return JSON.stringify([
      sorted(state.vars),
      sorted(state.frozen),
      [...state.exported].sort(),
      sorted(state.functions).map(([name, fn]) => [name, fn.maybeUndefined, fn.bodies.map((body) => this.id(body)).sort((a, b) => a - b)]),
      [...state.exportedFunctions].sort(),
      aliasesKey(state.aliases),
      state.aliasesUnknown,
      state.expandAliases ?? null,
      state.posix ?? null,
      sorted(state.hashed).map(([name, path]) => [name, path ?? null]),
      state.hashUnknown,
      [...state.refs].sort(),
      [...state.secretVars].sort(),
      [...state.inputs].sort(([a], [b]) => a - b),
      sorted(state.options).map(([name, on]) => [name, on ?? null]),
      [...state.maybeExported].sort(),
      [...state.maybeExportedFunctions].sort(),
      [...state.disabled].sort(),
      [...state.maybeDisabled].sort(),
      [...state.integers].sort(),
      [...state.maybeIntegers].sort(),
      // What a return puts back: a loop settled in one call isn't settled in another with other values outside.
      state.frames.map((frame) => [
        [...frame.locals].sort().map((name) => [name, JSON.stringify(frame.outer.get(name) ?? null)]),
        [...frame.unknown].sort(),
        JSON.stringify(frame.saved ? { ...frame.saved, set: [...frame.saved.set] } : null),
      ]),
      sorted(state.cases).map(([name, how]) => [name, how ?? null]),
      state.cwd ?? null,
      state.failedCwd ? [state.failedCwd.cwd ?? null] : null,
      [...state.entered].sort(),
      sorted(state.later).map(([slot, code]) => [slot, code.map((later) => later.key).sort()]),
    ]);
  }

  id(object: object): number {
    let id = this.ids.get(object);
    if (id === undefined) this.ids.set(object, (id = this.ids.size));
    return id;
  }

  /** A finding recorded even in a silent walk, for when the analysis stops short and a later walk won't see why. */
  alarm(message: string, span: [number, number]): void {
    if (!this.analysis.findings.some((finding) => finding.message === message))
      this.analysis.findings.push({ kind: 'too-deep', message, span });
  }

  /** A call for something that isn't a simple command (a `for` loop, arithmetic), for where findings point. */
  at(ctx: Context, state: State, node: { pos: number; end: number }): Call {
    return {
      span: this.span(ctx, node.pos, node.end),
      writes: [],
      reads: [],
      noFunctions: false,
      open: false,
      cwd: state.cwd,
      home: homeOf(state),
      ...xdgOf(state),
      ...(state.cwd === undefined && state.entered.size > 0 ? { entered: [...state.entered] } : {}),
    };
  }

  /** The definition of `node` parsed with `aliases`: the same object each time, so that states compare equal. */
  body(node: FunctionNode, ctx: Context): Body {
    const { aliases, source, outer } = ctx;
    const known = this.bodies.get(node) ?? [];
    const found = known.find((body) => sameAliases(body.aliases, aliases) && body.source === source);
    if (found) return found;
    const body = { node, aliases, source, outer };
    this.bodies.set(node, [...known, body]);
    return body;
  }

  /** Command substitutions and arithmetic evaluation hidden in `nodes`. */
  substitutions(nodes: readonly SyntaxNode[], state: State, ctx: Context): void {
    /** `again`: a substitution Bash parses again as it runs it. */
    const visit = (node: SyntaxNode, ctx: Context, again = false) => {
      if (node.type === 'Script') {
        const scriptCtx = node.source === undefined ? ctx : { ...ctx, source: node.source, outer: ctx.outer ?? [node.pos, node.end] };
        // An alias's text read word by word reads a substitution in it as a word: Bash looks up the commands in it.
        const inner = {
          ...scriptCtx,
          settled: 0,
          after: undefined,
          nesting: [...ctx.nesting, '$(…)'],
          captured: ctx.outputSubstitution ? ctx.captured : true,
          outputSubstitution: false,
        };
        // In POSIX mode Bash runs a command substitution as it parsed it with the line around it: with that line's
        // aliases, and none it defines itself. Otherwise it parses it again as it runs. A process substitution gets
        // both: the line's aliases, then those when it runs, so either may be what runs.
        if (state.posix !== false && !ctx.late) this.script(node, clone(state), inner, ctx.aliases, true);
        if (state.posix !== true || ctx.late || again) this.script(node, clone(state), inner);
        return;
      }
      if (node.type === 'ProcessSubstitution') {
        const output = node.text.startsWith('>(');
        return forEachChild(node, (child) => visit(child, { ...ctx, concurrent: true, outputSubstitution: output }, true));
      }
      if (node.type === 'ArithmeticExpansion') {
        const text = node.text.replace(/^\$(\(\(|\[)/, '').replace(/(\)\)|\])$/, '');
        if (node.expression === undefined || arithmeticMayFail(text, state)) this.mayAbort(state);
        if (node.expression) this.arithmetic(node.expression, state, ctx);
        return;
      }
      if (node.type === 'HereDocBody' && node.parts?.some((part) => part.type === 'ParameterExpansion' && part.text.includes("'"))) {
        // Bash expands the body as if it were in double quotes, so `'` in `${y:-'$(ls)'}` is only text, and `ls` runs.
        // The parser reads it as quoting, but not in a double-quoted string: the body is walked again as one.
        // So is `$` before one: `${y:-$'$(ls)'}` runs `ls` too.
        const text = node.parts.map((part) =>
          part.type === 'Literal'
            ? part.text.replaceAll(/\\[\s\S]|"/g, (m) => (m === '"' ? '\\"' : m))
            : part.type === 'ParameterExpansion'
              ? part.text.replaceAll(/\\[\s\S]|\$'/g, (m) => (m === "$'" ? "'" : m))
              : part.text,
        );
        this.expansions(text.join(''), state, ctx, this.at(ctx, state, node), 'here-document', true);
      }
      if (node.type === 'DoubleQuoted' || node.type === 'LocaleString' || node.type === 'HereDocBody') {
        // In `"${x:-"$"("ls)"}"`, and the same in `$"…"` or a here-document, Bash removes the inner quotes first and
        // expands what's left: `ls` runs. `$"…"` inside is quotes too: `$"""$"(` is `$(`.
        const expansion = /\$[({\w]|`/g;
        for (const part of node.parts ?? []) {
          if (part.type !== 'ParameterExpansion') continue;
          // A backslash in them escapes only what it escapes in double quotes; before anything else it's gone too. `$$`
          // is the shell's PID, so a `"` after it starts no `$"…"`.
          // A `'` in them is text, but Bash skips what's between two as it reads them, where the parser may take `$'` for
          // a string that hides what follows (`"${u:-'$'"$"("ls)"}"` runs `ls`): read again with them escaped.
          const bare = part.text
            .replaceAll(/\\[\s\S]|\$\$|\$?"((?:\\[\s\S]|[^"\\])*)"/g, (m, inner?: string) =>
              inner === undefined ? m : inner.replaceAll(/\\([^$`"\\\n])/g, '$1'),
            )
            .replaceAll("'", "\\'");
          if ((bare.match(expansion)?.length ?? 0) > (part.text.match(expansion)?.length ?? 0) || part.text.includes("$'"))
            this.expansions(bare, state, ctx, this.at(ctx, state, part), 'parameter', true);
          // And `$'…'` in it stands for what it decodes to, which is expanded: `"${x:-$'\x24(ls)'}"` runs `ls`.
          const decoded = decodeAnsiC(part.text);
          if (decoded !== part.text && /[$`]/.test(decoded.slice(1)))
            this.expansions(decoded, state, ctx, this.at(ctx, state, part), 'parameter', true);
        }
      }
      if (node.type === 'Word' && bracesDisagree(node)) {
        // Bash expands braces on the word's text first: they may make several of a substitution the parser read once.
        const where = this.span(ctx, node.pos, node.end);
        this.finding(ctx, 'parse-error', 'Braces Bash expands differently from the parser', where);
      }
      if ((node.type === 'Word' || node.type === 'Assignment') && ctx.source[node.end] === '#') {
        // `x=<(sort s)#; cat $x`: one word to Bash, as a `#` inside one starts no comment. The parser cut the line there.
        const where = this.span(ctx, node.pos, node.end + 1);
        this.finding(ctx, 'parse-error', 'A `#` inside a word, which the parser read as starting a comment', where);
      }
      if (node.type === 'Word' && !node.parts && /['"`]|\$[({\w@*#?$!-]/.test(node.text)) {
        // `ls[ $(cat q) ]''`: one word to Bash, which expands what's in it. The parser kept it all as plain text.
        const where = this.span(ctx, node.pos, node.end);
        this.finding(ctx, 'parse-error', 'A word with quotes or expansions the parser read as plain text', where);
      }
      // In a `${…}` too, past quotes: `"${u:-"$"\`, a newline and `(ls)"}"` runs `ls`.
      if (
        ((node.type === 'Literal' || (node.type === 'Word' && !node.parts)) && /\$\\\n/.test(node.text)) ||
        // In braces too, whose alternatives are joined before variables are read: `{$\`, a newline and `,}s` is `$s`.
        (node.type === 'Word' && node.text.includes('{') && /\$\\\n/.test(node.text)) ||
        (node.type === 'ParameterExpansion' && /\$["']*\\\n/.test(node.text))
      ) {
        const where = this.span(ctx, node.pos, node.end);
        this.finding(ctx, 'parse-error', 'A `$` before a line continuation, which Bash joins to what follows', where);
      }
      if (node.type === 'Word' && ctx.source.startsWith('\\\n', node.end) && /[^\s;&|()<>]/.test(ctx.source[node.end + 2] ?? ' ')) {
        // `cat <(sort y)\`, a newline and `x`: one word to Bash (`/dev/fd/63x`). The parser ended it at the backslash.
        const where = this.span(ctx, node.pos, node.end + 3);
        this.finding(ctx, 'parse-error', 'A word the parser ended at a line continuation, which Bash joins to what follows', where);
      }
      if (unterminated(node)) this.finding(ctx, 'parse-error', "An expansion that's never closed", this.span(ctx, node.pos, node.end));
      if (ctx.quoted && node.type === 'ParameterExpansion' && node.text.includes("$'")) {
        // `"$(echo ${y:-$'\x24(ls)'})"`: the `$'…'` is decoded, then what it holds is expanded, as in double quotes.
        const decoded = decodeAnsiC(node.text);
        if (decoded !== node.text) this.expansions(decoded, state, ctx, this.at(ctx, state, node), 'parameter', true);
      }
      if (node.type === 'ParameterExpansion' && node.operation?.type === 'Unknown')
        this.finding(ctx, 'parse-error', `An expansion the parser couldn't read: ${node.text}`, this.span(ctx, node.pos, node.end));
      if (node.type === 'ParameterExpansion' && node.operation?.type === 'Default' && /^:?=$/.test(node.operation.operator)) {
        // `${x:=v}` assigns x when it's unset (or empty); `${!x:=v}` the variable x names.
        const call = this.at(ctx, state, node);
        if (node.prefix === '!') this.anyVariable(state, ctx, call, `${node.text} assigns a variable named only at run time`);
        else if (/^[A-Za-z_]\w*$/.test(node.parameter))
          state.vars.set(node.parameter, this.assigned(node.parameter, { kind: 'dynamic' }, state, ctx, call, true));
      }
      if (node.type === 'ParameterExpansion') {
        if (expansionMayFail(node, state)) this.mayAbort(state);
        if (node.index && node.index.value !== '@' && node.index.value !== '*') this.arithmeticWord(node.index, state, ctx, true);
        if (node.operation?.type === 'Slice') {
          this.arithmeticWord(node.operation.offset, state, ctx, true);
          if (node.operation.length) this.arithmeticWord(node.operation.length, state, ctx, true);
        }
        this.indirection(node, state, ctx);
      }
      if (
        node.type === 'Word' &&
        (node.parts?.filter((part) => part.type === 'Literal') ?? [node]).some((part) => /[<>]\(/.test(part.text))
      ) {
        // `2>(…)`: one word to Bash, with a process substitution after the digits. The parser read it as plain text.
        const span = this.span(ctx, node.pos, node.end);
        this.finding(ctx, 'parse-error', 'A process substitution after other text in a word, which the parser read as text', span);
        const source = `: ${node.text.slice(node.text.search(/[<>]\(/))}`;
        const inner = {
          ...ctx,
          source,
          outer: span,
          nesting: [...ctx.nesting, '<(…)'],
          depth: ctx.depth + 1,
          concurrent: true,
          settled: 0,
          after: undefined,
        };
        if (ctx.depth < this.maxDepth) this.substitutions(this.parse(source).commands, state, inner);
      }
      if (node.type === 'Assignment' && node.value.type === 'Word' && !node.value.parts && /^\(.*[$`<>]/s.test(node.value.text)) {
        // `v=(…)x`: no array, but a string Bash expands, parentheses and all. The parser read it as plain text.
        const where = this.span(ctx, node.pos, node.end);
        this.finding(ctx, 'parse-error', 'An array assignment with text after it, which Bash expands as a string', where);
      }
      if (
        (node.type === 'Redirect' || node.type === 'HereString' || node.type === 'HereDoc') &&
        node.descriptor?.type === 'FileDescriptorVariable'
      ) {
        // `exec {fd}>f` assigns fd the descriptor's number.
        // `{a[i]}>f` evaluates the subscript and assigns that element.
        const [variable = '', element] = node.descriptor.name.split(/(?=\[)/, 2) as [string?, string?];
        const call = this.at(ctx, state, node);
        if (element !== undefined) this.subscript(node.descriptor.name, state, ctx, call);
        const whole = element === undefined || lookupIn(state)(variable) === undefined;
        state.vars.set(variable, this.assigned(variable, { kind: 'dynamic', ...(whole ? { numeric: true } : {}) }, state, ctx, call, true));
      }
      if (node.type === 'HereDoc' && !node.delimiter?.quoted && node.body.parts?.some((part) => part.type !== 'Literal')) {
        // Bash joins the body's lines before it reads anything in them, quotes included: `$(cat '.en\⏎v')` reads
        // `.env`. The parser kept the line break in the quotes, so the text Bash reads is walked instead.
        const text = hereDocLines(node.body.text, node.operator === '<<-');
        if (text !== node.body.text) {
          this.expansions(text, state, ctx, this.at(ctx, state, node.body), 'here-document');
          return forEachChild(node, (child) => child !== node.body && visit(child, ctx));
        }
      }
      if (node.type === 'Assignment' && node.index) this.arithmeticWord(node.index, state, ctx, true);
      if (node.type === 'Assignment' && node.value.type === 'ArrayValue') {
        // `a=([i]=v)`: the subscript is arithmetic, as in `a[i]=v`.
        for (const element of node.value.elements) {
          if (!element.text.startsWith('[')) continue;
          const end = subscriptEnd(element.text);
          if (end === -1) {
            // `[a[1]=1); …]=2`: Bash reads on to the `]` that closes the first, past where the parser ended the element.
            const where = this.span(ctx, element.pos, element.end);
            this.finding(ctx, 'parse-error', "A subscript whose brackets don't close where the parser ended it", where);
            continue;
          }
          if (!/^\]\+?=/.test(element.text.slice(end))) continue;
          const subscript = element.text.slice(1, end);
          this.unquoted(subscript, state, ctx, element);
          // Bash expands the subscript, then expands what that leaves again: `['$'('ls')]=1` runs `ls`, and so does
          // `[$k]=1` with `k='$(ls)'`. What it leaves may be any code when it's only known at run time.
          const call = this.at(ctx, state, element);
          const bare = unquote(subscript);
          if (bare !== subscript && /[$`]/.test(bare)) this.expansions(bare, state, ctx, call, 'subscript');
          const expanded = expandText(subscript, lookupIn(state));
          if (typeof expanded !== 'string' && /[$`]/.test(subscript))
            this.finding(ctx, 'dynamic-script', `An array subscript Bash expands twice is only known at run time: ${subscript}`, call.span);
          else if (typeof expanded === 'string' && expanded !== bare && /[$`]/.test(expanded))
            this.expansions(expanded, state, ctx, call, 'subscript');
          this.arithmeticText(subscript, state, ctx, element.text, this.span(ctx, element.pos, element.end));
        }
      }
      if (node.type === 'TestBinary' && ['-eq', '-ne', '-lt', '-le', '-gt', '-ge'].includes(node.operator)) {
        this.arithmeticWord(node.left, state, ctx);
        this.arithmeticWord(node.right, state, ctx);
      }
      if (node.type === 'TestUnary' && node.operator === '-v') {
        // `[[` neither splits nor globs its operands.
        const value = resolveValue(node.operand, lookupIn(state));
        const arg = value.kind === 'static' ? value : dynamicArg(node.operand.text, 'variable', false, '');
        this.nameWord(arg, state, ctx, this.at(ctx, state, node));
      }
      const inner = node.type === 'HereDocBody' ? { ...ctx, late: true } : ctx;
      // Backquotes are parsed as they run, like a process substitution.
      const backquoted = node.type === 'CommandExpansion' && node.text.startsWith('`');
      if (backquoted && hereDocLines(node.text, false) !== node.text) {
        // Bash joins a backquoted body's continued lines before it reads anything in it, quotes included:
        // `` `ls 'r\⏎s'` `` runs `ls rs`. The parser kept the line break in the quotes, so the text Bash reads is walked.
        const text = hereDocLines(node.text, false);
        return this.expansions(text, state, ctx, this.at(ctx, state, node), 'backquotes', ctx.quoted === true);
      }
      forEachChild(node, (child) =>
        visit(child, node.type === 'DoubleQuoted' && child.type === 'CommandExpansion' ? { ...inner, quoted: true } : inner, backquoted),
      );
    };
    for (const node of nodes) visit(node, ctx);
  }

  /**
   * A word Bash evaluates as arithmetic (`[[ x -eq y ]]`, an index, an offset): an expression, after expansion. When it's
   * `expanded` as arithmetic is (not `[[`'s operands), quotes in it quote nothing.
   */
  arithmeticWord(word: Word, state: State, ctx: Context, expanded = false): void {
    if (expanded) this.unquoted(word.text, state, ctx, word);
    const span = this.span(ctx, word.pos, word.end);
    const item = operand(word.value, word.parts, lookupIn(state));
    if (item.kind === 'name') this.arithmeticText(word.value, state, ctx, word.text, span);
    else if (item.kind === 'text') this.arithmeticText(item.text, state, ctx, word.text, span);
    else if (item.kind === 'dynamic')
      this.finding(ctx, 'dynamic-arithmetic', `Arithmetic operand is only known at run time: ${word.text}`, span);
  }

  /**
   * Bash expands arithmetic `text` (`node`'s) as if it were in double quotes, where single quotes are only text:
   * `$(( '$(ls)' ))` runs `ls`, and so does `$(( '$('l's)' ))`. With one in it, all of it is walked as a
   * here-document's body, where they're text too.
   */
  unquoted(text: string, state: State, ctx: Context, node: { pos: number; end: number }): void {
    if (!/['"]/.test(text) || !/[$`]/.test(text)) return;
    if (text.includes("'")) this.expansions(text, state, ctx, this.at(ctx, state, node), 'arithmetic');
    // `$'…'` stands for what it decodes to first: `$'\x24(ls)'` is `$(ls)`.
    const decoded = decodeAnsiC(text);
    if (decoded !== text && /[$`]/.test(decoded)) this.expansions(decoded, state, ctx, this.at(ctx, state, node), 'arithmetic');
    // `$"…"` is translated as Bash parses, and what it leaves with what's around it can't be followed.
    if (text.includes('$"')) this.finding(ctx, 'unknown-syntax', `A $"…" string in arithmetic: ${text}`, this.at(ctx, state, node).span);
    // Double quotes are gone too when a subscript is expanded again: `a[$"$"(ls)]` runs `ls`.
    const expansion = /\$[({\w]|`/g;
    const bare = text.replaceAll(/\\[\s\S]|\$?"((?:\\[\s\S]|[^"\\])*)"/g, (m, inner?: string) => inner ?? m);
    if ((bare.match(expansion)?.length ?? 0) > (text.match(expansion)?.length ?? 0))
      this.expansions(bare, state, ctx, this.at(ctx, state, node), 'arithmetic');
  }

  /**
   * Arithmetic in `text` (a variable's value, a subscript), which Bash parses and evaluates when it gets there. Whether
   * its result is surely a number. `seen` holds the variables being evaluated, to stop at a value that refers to itself.
   */
  arithmeticText(text: string, state: State, ctx: Context, label: string, span: [number, number], seen = new Set<string>()): boolean {
    if (!text.trim()) return true;
    if (seen.size > 32) {
      this.finding(ctx, 'dynamic-arithmetic', `Arithmetic nests deeper than the analysis follows: ${label}`, span);
      return false;
    }
    const script = parse(`(( ${text} ))`);
    const command = script.commands[0]?.command;
    if ((script.errors?.length ?? 0) > 0 || script.commands.length !== 1 || command?.type !== 'ArithmeticCommand' || !command.expression) {
      this.finding(ctx, 'dynamic-arithmetic', `Arithmetic expression is only known at run time: ${label}`, span);
      return false;
    }
    const numeric = this.numericExpression(command.expression, state, seen);
    this.arithmetic(command.expression, state, ctx, seen, span);
    return numeric;
  }

  /**
   * Arithmetic: its operands are evaluated in turn (a variable's value is an expression, and so is a subscript), and its
   * assignments change variables. `span` is where to report what's found in text parsed from elsewhere; without it, the
   * expression is in the source and the substitutions in it run first.
   */
  arithmetic(expression: ArithmeticExpression, state: State, ctx: Context, seen = new Set<string>(), span?: [number, number]): void {
    if (!span) {
      this.substitutions([expression], state, ctx);
      this.unquoted(ctx.source.slice(expression.pos, expression.end), state, ctx, expression);
    }
    const where = (node: SyntaxNode) => span ?? this.span(ctx, node.pos, node.end);
    const lookup = lookupIn(state);
    const reads = new Map<SyntaxNode, boolean>();
    const writes: { variable: string; numeric: boolean }[] = [];
    const visit = (node: SyntaxNode) => {
      if (node.type === 'Script') {
        this.finding(ctx, 'dynamic-arithmetic', 'Arithmetic result depends on a run-time substitution', where(node));
        return;
      }
      const target =
        node.type === 'ArithmeticBinary' && /^([-+*/%&|^]|<<|>>)?=$/.test(node.operator)
          ? node.left
          : node.type === 'ArithmeticUnary' && (node.operator === '++' || node.operator === '--')
            ? node.operand
            : undefined;
      if (target?.type === 'ArithmeticWord') {
        reads.set(target, node.type === 'ArithmeticUnary' || (node.type === 'ArithmeticBinary' && node.operator !== '='));
        // The target is a name once expanded: \`(( $x = 1 ))\` assigns the variable x names.
        const text = /^[A-Za-z_]\w*\[/.test(target.value) ? target.value : expanded(target.value, target.parts, lookup);
        const variable = text === undefined ? undefined : /^([A-Za-z_]\w*)(?:\[[\s\S]*\])?$/.exec(text)?.[1];
        if (variable) {
          writes.push({ variable, numeric: this.numericExpression(expression, state, new Set(seen)) });
        } else {
          this.anyVariable(
            state,
            ctx,
            { ...this.at(ctx, state, expression), span: where(target) },
            `Arithmetic assigns a variable named only at run time: ${target.value}`,
          );
        }
      }
      if (node.type === 'ArithmeticWord')
        return this.operand(node, reads.get(node) ?? true, state, ctx, seen, where(node), span !== undefined);
      forEachChild(node, visit);
    };
    visit(expression);
    for (const { variable, numeric } of writes) {
      // Bash may not get to it (`1 || (x = 0)`, an error before it, a word it doesn't expand, a key of an associative
      // array) or assign one element only, so what the variable held may still be there: a number only if that was one.
      const old = lookup(variable);
      const was = old === undefined || (old.kind === 'static' ? /^\s*-?\d*\s*$/.test(old.value) : old.numeric === true);
      const value: Value = { kind: 'dynamic', ...(numeric && was ? { numeric: true } : {}) };
      state.vars.set(variable, this.assigned(variable, value, state, ctx, this.at(ctx, state, expression), true));
    }
  }

  /**
   * An operand: its subscript is evaluated, and so is the value it reads (`reads`: not the target of a plain `=`). In
   * text from elsewhere (`fromText`: a variable's value), Bash expands the subscript first, and the substitutions in it
   * run: `x='a[$(ls)]'; echo $((x))` runs `ls`. In the source, they were walked with the expression.
   */
  operand(
    word: { value: string; parts?: Word['parts'] },
    reads: boolean,
    state: State,
    ctx: Context,
    seen: Set<string>,
    span: [number, number],
    fromText = false,
  ): void {
    const subscript = /^[^[]*?\[([\s\S]*)\]\}?$/.exec(word.value)?.[1];
    if (subscript !== undefined && subscript !== '@' && subscript !== '*') {
      if (fromText && /[$`]/.test(subscript)) this.expansions(subscript, state, ctx, this.spanned(ctx, state, span), 'subscript');
      this.arithmeticText(subscript, state, ctx, word.value, span, seen);
    }
    if (!reads) return;
    const item = operand(word.value, word.parts, lookupIn(state));
    if (item.kind === 'name') this.arithmeticVariable(item.name, state, ctx, span, seen);
    else if (item.kind === 'text' && item.text !== word.value)
      this.arithmeticText(item.text, state, ctx, word.value, span, new Set([...seen, `\0${seen.size}`]));
    else if (item.kind !== 'number')
      this.finding(ctx, 'dynamic-arithmetic', `Arithmetic operand is only known at run time: ${word.value}`, span);
  }

  /**
   * A variable's name as a builtin reads it (`read`, `printf -v`, `unset`, `test -v`, what `${!x}` refers to): Bash
   * expands a subscript in it, quotes in it quoting nothing, so the substitutions there run, then evaluates it.
   */
  subscript(name: string, state: State, ctx: Context, call: Call): void {
    const subscript = /^[A-Za-z_]\w*\[([\s\S]*)\]$/.exec(name)?.[1];
    if (subscript === undefined || subscript === '@' || subscript === '*') return;
    // With a `'` in it, `unquoted` walks it as a here-document's body, as this would.
    if (/[$`]/.test(subscript) && !subscript.includes("'")) this.expansions(subscript, state, ctx, call, 'subscript');
    this.unquoted(subscript, state, ctx, { pos: call.span[0], end: call.span[1] });
    this.arithmeticText(subscript, state, ctx, name, call.span);
  }

  /** A word Bash reads as a variable's name (`[[ -v x ]]`): one only known at run time may hold any subscript. */
  nameWord(arg: Arg | undefined, state: State, ctx: Context, call: Call): void {
    if (!arg) return;
    if (arg.kind === 'static') return this.subscript(arg.value, state, ctx, call);
    this.finding(ctx, 'dynamic-script', `A variable name only known at run time, whose subscript Bash evaluates: ${arg.text}`, call.span);
  }

  /**
   * `${!x}` reads the variable x names, subscript and all: `x='a[$(ls)]'; echo "${!x}"` runs `ls`. `${x@P}` expands
   * x's value as a prompt string.
   */
  indirection(node: Extract<WordPart, { type: 'ParameterExpansion' }>, state: State, ctx: Context): void {
    const call = this.at(ctx, state, node);
    const lookup = lookupIn(state);
    const value = (name: string, index?: Word): Arg => {
      const known = index ? undefined : lookup(name);
      return known?.kind === 'static' ? { kind: 'static', value: known.value } : dynamicArg(`\${${name}}`, 'variable', false, '');
    };
    const elements = node.index !== undefined && /^[@*]$/.test(node.index.value);
    const indirect = node.prefix === '!' && node.operation?.type !== 'Names' && !elements;
    if (indirect) this.nameWord(value(node.parameter, node.index), state, ctx, call);
    if (node.operation?.type !== 'Transform' || node.operation.operand.value !== 'P') return;
    const target = indirect ? value(node.parameter, node.index) : undefined;
    const text =
      target === undefined
        ? value(node.parameter, node.index)
        : target.kind === 'static' && /^[A-Za-z_]\w*$/.test(target.value)
          ? value(target.value)
          : dynamicArg(node.text, 'variable', false, '');
    if (text.kind === 'static') this.prompt(text.value, state, ctx, call, node.text);
    else this.finding(ctx, 'dynamic-script', `${node.text} expands a prompt string only known at run time`, call.span);
  }

  /**
   * A prompt string: Bash decodes its escapes, then expands it, running the substitutions in it. An escape may make
   * one, or change one: `\044(ls)` runs `ls`, and `$(ls\nid)` runs `id` too.
   */
  prompt(text: string, state: State, ctx: Context, call: Call, label: string): void {
    this.expansions(text, state, ctx, call, label);
    const decoded = decodePrompt(text);
    if (!/[$`]/.test(decoded.text)) return;
    if (decoded.dynamic) this.finding(ctx, 'dynamic-script', `${label} expands an escape whose value is only known at run time`, call.span);
    if (decoded.text !== text) this.expansions(decoded.text, state, ctx, call, label);
  }

  /** A call at `span`, for code found in text from elsewhere. */
  spanned(ctx: Context, state: State, span: [number, number]): Call {
    return { ...this.at(ctx, state, { pos: span[0], end: span[1] }), span };
  }

  /** A variable read in arithmetic: Bash evaluates its value as an expression, recursively. */
  arithmeticVariable(variable: string, state: State, ctx: Context, span: [number, number], seen: Set<string>): void {
    const value = arithmeticLookup(state, variable);
    if (!value || numericValue(value)) return;
    if (value.kind === 'dynamic')
      return this.finding(ctx, 'dynamic-arithmetic', `Arithmetic value of \`${variable}\` is only known at run time`, span);
    if (seen.has(variable)) return this.finding(ctx, 'dynamic-arithmetic', `Arithmetic variable \`${variable}\` refers to itself`, span);
    this.arithmeticText(value.value, state, ctx, variable, span, new Set([...seen, variable]));
  }

  /** Whether `expression` surely evaluates to a number, with the values variables hold now. */
  numericExpression(expression: ArithmeticExpression, state: State, seen: Set<string>): boolean {
    const lookup = lookupIn(state);
    const nested = (text: string, next: Set<string>) => {
      if (next.size > 32) return false;
      const script = parse(`(( ${text} ))`);
      const command = script.commands[0]?.command;
      return (
        (script.errors?.length ?? 0) === 0 &&
        command?.type === 'ArithmeticCommand' &&
        !!command.expression &&
        this.numericExpression(command.expression, state, next)
      );
    };
    const value = (name: string): boolean => {
      const current = arithmeticLookup(state, name);
      if (!current || numericValue(current)) return true;
      if (current.kind === 'dynamic' || seen.has(name)) return false;
      return !current.value.trim() || nested(current.value, new Set([...seen, name]));
    };
    const plainTargets = new Set<SyntaxNode>();
    let numeric = true;
    const visit = (node: SyntaxNode) => {
      if (!numeric) return;
      if (node.type === 'Script' || node.type === 'ArithmeticCommandExpansion') {
        numeric = false;
        return;
      }
      if (node.type === 'ArithmeticBinary' && node.operator === '=') plainTargets.add(node.left);
      if (node.type === 'ArithmeticWord') {
        if (plainTargets.has(node)) return;
        const item = operand(node.value, node.parts, lookup);
        if (item.kind === 'name') numeric = value(item.name);
        else if (item.kind === 'text') numeric = nested(item.text, new Set([...seen, `\0${seen.size}`]));
        else if (item.kind === 'dynamic') numeric = false;
        return;
      }
      forEachChild(node, visit);
    };
    visit(expression);
    return numeric;
  }

  simple(parsed: Command, state: State, outer: Context): void {
    const command = rejoined(parsed);
    // A substitution that read a secret puts it in this command's words (`echo "$(cat .env)"`, `x=$(cat .env)`).
    const seen = this.analysis.invocations.length;
    const held = new Map(state.vars);
    this.substitutions([command], state, outer);
    // Bash expands the words first, then each assignment, then the redirections: a variable a word assigns
    // (`${c:=rm}`) is seen by a substitution in an assignment or a redirection, wherever that is in the text. Those
    // are walked again below with what the walk above assigned.
    const assigning = state.vars.size !== held.size || [...state.vars].some(([name, value]) => held.get(name) !== value);
    const substituted = this.readSecretSince(seen);
    const ctx = { ...outer, captured: captures(outer, command.redirects) };
    const lookup = lookupIn(state);
    const assignments = command.prefix.filter((item): item is Assignment => item.type === 'Assignment');
    const files = redirections(command.redirects, lookup, this.outputsRead);
    files.reads.push(...inherited(command.redirects, state.inputs));
    // `exec` with no command opens (or closes) descriptors for the rest of the script.
    if (argv0Is(command, 'exec') && command.suffix.every((item) => item.type !== 'Word')) opened(command.redirects, lookup, state.inputs);
    const span = this.span(ctx, command.pos, command.end);
    const argv = command.name ? [...resolveWord(command.name, lookup), ...command.suffix.flatMap((item) => argument(item, lookup))] : [];
    const call: Call = {
      span,
      writes: files.writes,
      reads: files.reads,
      ...(command.name && aliasable(command.name) ? { command } : {}),
      noFunctions: false,
      open: false,
      cwd: state.cwd,
      home: homeOf(state),
      ...xdgOf(state),
      ...(state.cwd === undefined && state.entered.size > 0 ? { entered: [...state.entered] } : {}),
      ...(substituted || this.expandsSecret([command], state) || this.assignsSecretInteger(assignments, argv, state)
        ? { secrets: option(state, 'xtrace') === false ? true : 'traced' }
        : {}),
      // Only its length or a part of it (`${#GITHUB_TOKEN}`, `${GITHUB_TOKEN:0:4}`): read, not printed whole.
      ...(!substituted && this.expandsSecret([command], state) && !this.expandsSecret([command], state, true) ? { partial: true } : {}),
      // `dotglob`, or a GLOBIGNORE that turns it on: a wildcard matches a leading dot.
      ...(option(state, 'dotglob') !== false || globIgnored(state) ? { dots: true } : {}),
    };
    // A command's redirections see what its words assigned, and never its temporary environment (`x=a cmd >$x.out`).
    if (argv.length > 0 && assigning) this.substitutions(command.redirects, state, outer);
    const before = new Map(assignments.map(({ name }) => [name, state.vars.get(name)]));
    // Before a command, they're its temporary environment: a function or builtin sees them as variables, and a local
    // of the same name starts with the value (see `Context.temporary`).
    const temporary = new Map<string, Value>();
    for (const [index, assignment] of assignments.entries()) {
      // Bash makes each assignment before it expands the next: in `c=rm x=$($c f)`, the substitution runs `rm`. Walked
      // above with the values from before, it's walked again with these.
      if (index > 0 || assigning) this.substitutions([assignment], state, outer);
      // Alone, an assignment to a read-only variable is an error that skips the rest of the line.
      if (argv.length === 0 && state.frozen.has(assignment.name)) this.mayAbort(state);
      const value = tildeExpanded(
        assignmentValue(assignment, lookup),
        'text' in assignment.value ? assignment.value.text : undefined,
        state,
        true,
      );
      // Assigned for good, it holds a secret when what it's given expands or substitutes one.
      if (argv.length === 0) {
        if (substituted || this.expandsSecret([assignment], state)) state.secretVars.add(assignment.name);
        else state.secretVars.delete(assignment.name);
      }
      const stored = this.assigned(assignment.name, value, state, ctx, call, argv.length === 0);
      state.vars.set(assignment.name, stored);
      temporary.set(assignment.name, stored);
      // Bash is in POSIX mode while the command runs, and after it too when it's a special builtin, which keeps the
      // variable.
      if (argv.length > 0 && assignment.name === 'POSIXLY_CORRECT') maybePosix(state, true);
      // With `set -x`, Bash expands PS4 to trace each assignment, and the command after them with them in place.
      this.between(state, ctx);
    }
    // With no command, Bash assigns first and then redirects, with the new values (`x=/tmp >$x/f`).
    if (argv.length === 0 && assignments.length > 0) {
      this.substitutions(command.redirects, state, outer);
      const after = redirections(command.redirects, lookupIn(state), this.outputsRead);
      call.writes = after.writes;
      call.reads = after.reads;
    }
    this.gitWrites(call.writes, ctx, call);
    this.wrote(call.writes, call, 'contents');
    const opens = call.writes.length > 0 || call.reads.length > 0;
    const stays = new Map<string, boolean>();
    const inner =
      argv.length > 0 && temporary.size > 0
        ? {
            ...ctx,
            temporary: new Set([...(ctx.temporary ?? []), ...temporary.keys()]),
            kept: { depth: ctx.depth, calls: ctx.calls, names: stays, before },
          }
        : ctx;
    // A file Bash can't open stops the command before it runs, along with what it would change (`alias x=y <nofile`).
    const dispatched = this.analysis.invocations.length;
    if (argv.length > 0 && opens) settle(state, [clone(state), this.branch(state, inner, (s, c) => this.dispatch(argv, s, c, call))]);
    else if (argv.length > 0) this.dispatch(argv, state, inner, call);
    if (argv.length > 0 && this.readSecretSince(dispatched)) this.keepsSecret(argv, state);
    if (argv.length > 0) {
      // Gone after it: what was there before is back, unless POSIX mode keeps them (after a special builtin). What a
      // builtin or function assigned to one of them (`z=a declare z=b`) is gone too, unless it went global
      // (`declare -g`, `export`): the value is only known at run time.
      for (const name of stays.keys()) if (!temporary.has(name)) ctx.kept?.names.set(name, false);
      for (const [name, value] of temporary) {
        // Exported or read-only, it stays with its value, unless a file Bash couldn't open stopped the command.
        const stay = stays.get(name);
        if (stay !== undefined) {
          if (opens || !stay) state.vars.set(name, { kind: 'dynamic' });
          continue;
        }
        const back = before.get(name);
        const kept = state.posix === false ? back : back && sameValue(back, value) ? back : { kind: 'dynamic' as const };
        if (!sameValue(state.vars.get(name), value)) state.vars.set(name, { kind: 'dynamic' });
        else if (kept) state.vars.set(name, kept);
        else state.vars.delete(name);
      }
      return;
    }
    if (opens || call.secrets !== undefined) this.emit(ctx, call, ':', 'builtin', [{ kind: 'static', value: ':' }], emptyParsed());
  }

  /** Whether an invocation emitted since `start` read a secret. */
  readSecretSince(start: number): boolean {
    return this.analysis.invocations.slice(start).some((invocation) => invocation.effects.includes('secrets:read'));
  }

  /**
   * A builtin that read a secret into variables keeps it there: `read l < .env`, `mapfile a < .env`, `printf -v x
   * "$GITHUB_TOKEN"`, `declare x="$GITHUB_TOKEN"`. Every name among its words may be one, and so may REPLY and MAPFILE.
   */
  keepsSecret(argv: Arg[], state: State): void {
    const [head, ...args] = argv;
    if (head?.kind !== 'static' || !/^(read|mapfile|readarray|printf|declare|typeset|local|export|readonly)$/.test(head.value)) return;
    for (const arg of args) {
      const name = arg.kind === 'static' ? /^([A-Za-z_]\w*)(\[|\+?=|$)/.exec(arg.value)?.[1] : undefined;
      if (name) state.secretVars.add(name);
    }
    if (head.value === 'read') state.secretVars.add('REPLY');
    if (/^(mapfile|readarray)$/.test(head.value)) state.secretVars.add('MAPFILE');
  }

  /** Runs `argv` as the shell would: an alias, a function, a builtin, or a program. */
  dispatch(argv: Arg[], state: State, ctx: Context, call: Call): void {
    const [head] = argv;
    if (!head) return;
    if (ctx.depth > this.maxDepth) return this.finding(ctx, 'too-deep', 'Commands nest deeper than the analysis follows', call.span);
    if (head.kind === 'dynamic') {
      this.finding(ctx, 'dynamic-command', `The command name is only known at run time: ${head.text}`, call.span);
      const parsed = emptyParsed();
      parsed.positionals = this.withAppended(argv.slice(1), ctx, call);
      parsed.maybeOptions = true;
      this.emit(ctx, call, null, 'external', argv, parsed);
      // A word that expands to nothing leaves the next one as the command, past alias expansion.
      if (head.split && head.prefix === '' && argv.length > 1) {
        settle(state, [
          clone(state),
          this.branch(state, ctx, (s, c) => this.dispatch(argv.slice(1), s, c, { ...call, command: undefined })),
        ]);
      }
      return;
    }
    const name = head.value;
    // Bash looks a command word up as an alias as it's written, braces and all, and not after an assignment and then a
    // redirection (`x=1 >f rm`).
    const command = call.command && !assignedThenRedirected(call.command) ? call.command : undefined;
    if (command && !ctx.externalOnly && ctx.aliases.expand !== false && this.alias(aliasName(command.name!), argv, state, ctx, call))
      return;
    const defined = ctx.externalOnly || call.noFunctions ? undefined : state.functions.get(name);
    // In POSIX mode, a special builtin is found before a function: one that may be in it may run either.
    const special = specialBuiltins.has(name) && !state.disabled.has(name) && state.posix !== false;
    const fn =
      defined && special && state.posix === true && !state.maybeDisabled.has(name)
        ? undefined
        : defined && special
          ? { ...defined, maybeUndefined: true }
          : defined;
    if (fn) {
      this.emit(ctx, call, name, 'function', argv, emptyParsed());
      const outcomes = fn.bodies.map(({ node, aliases, source, outer }) => {
        if (ctx.calls.includes(node)) {
          this.finding(ctx, 'too-deep', `Recursive function \`${name}\` cannot be followed further`, call.span);
          return clone(state);
        }
        // The body was parsed, aliases and all, when it was defined.
        const returns: State[] = [];
        // A loop around the call is out of reach of a `break` in the body.
        const inner = {
          ...ctx,
          source,
          outer,
          calls: [...ctx.calls, node],
          aliases,
          expanding: [],
          settled: 0,
          after: undefined,
          loops: [],
          returns,
        };
        return this.branch(state, inner, (s, c) => {
          s.frames = [...s.frames, { locals: new Set(), outer: new Map(), unknown: new Set() }];
          this.node(node.body, s, c);
          for (const other of returns) join(s, other);
          restore(s, state);
        });
      });
      settle(state, fn.maybeUndefined ? [...outcomes, clone(state)] : outcomes);
      if (!fn.maybeUndefined) return;
    }
    if (!ctx.externalOnly && builtins.has(name) && !state.disabled.has(name)) {
      if (!state.maybeDisabled.has(name)) return this.builtin(name, argv, state, ctx, call);
      // One `enable -n` may have turned off runs the builtin or the program.
      const builtin = this.branch(state, ctx, (s, c) => this.builtin(name, argv, s, c, call));
      const program = this.branch(state, ctx, (s, c) => {
        if (!name.includes('/')) this.notFound(argv, s, c, call);
        this.program(argv, s, c, call);
      });
      settle(state, [builtin, program]);
      return;
    }
    if (!ctx.externalOnly && !name.includes('/')) this.notFound(argv, state, ctx, call);
    this.program(argv, state, ctx, call);
  }

  /**
   * The program may not be found, and Bash then calls `command_not_found_handle` with the command line, in a subshell.
   * Not `exec`, nor a wrapper (`env`), which look programs up themselves.
   */
  notFound(argv: Arg[], state: State, ctx: Context, call: Call): void {
    const name = 'command_not_found_handle';
    const handler = state.functions.get(name);
    if (!handler) return;
    const subshell = clone(state);
    subshell.functions.set(name, { ...handler, maybeUndefined: false });
    this.dispatch([{ kind: 'static', value: name }, ...argv], subshell, ctx, { ...call, command: undefined, noFunctions: false });
  }

  /**
   * Expands an alias in place of the command word; `true` when that's all that runs. When aliases may be on or off,
   * both ways are walked.
   */
  alias(name: string, argv: Arg[], state: State, ctx: Context, call: Call): boolean {
    const { table, unknown, expand } = ctx.aliases;
    const at = call.command?.name?.pos;
    if (at !== undefined && at < ctx.settled) return false;
    if (!table.has(name) || (at === undefined ? ctx.expanding.some((alias) => alias.name === name) : active(ctx, at).includes(name))) {
      if (unknown) this.finding(ctx, 'unknown-alias', `\`${name}\` may be an alias defined at run time`, call.span);
      return false;
    }
    const { value, maybe } = table.get(name)!;
    if (value === undefined) {
      this.finding(ctx, 'unknown-alias', `\`${name}\` is an alias whose value is only known at run time`, call.span);
      return false;
    }
    const expanded = (s: State, c: Context) => this.expandAlias(name, value, call.command!, s, c, call);
    if (expand && !maybe) {
      expanded(state, ctx);
    } else {
      settle(state, [
        this.branch(state, ctx, expanded),
        this.branch(state, ctx, (s, c) => this.dispatch(argv, s, c, { ...call, command: undefined })),
      ]);
    }
    return true;
  }

  /**
   * Bash reads an alias's text in place of the command word, and the command on from there (`readAlias`). What it
   * read is parsed again, its words already looked up left alone (`Context.settled`).
   */
  expandAlias(name: string, value: string, command: Command, state: State, ctx: Context, call: Call): void {
    if (ctx.depth >= this.maxDepth)
      return this.finding(ctx, 'too-deep', `Aliases nest deeper than the analysis follows (${name})`, call.span);
    const reads = this.readAlias(name, value, command, state, ctx, call);
    if (reads.length < 2) return this.walkAlias(reads[0], name, value, command, state, ctx, call);
    // Bash 5.2 and 5.3 read it differently: what either runs is what may run.
    settle(
      state,
      reads.map((read) => this.branch(state, ctx, (s, c) => this.walkAlias(read, name, value, command, s, c, call))),
    );
  }

  /** Parses and walks what Bash read for an alias (`read`), or the alias's text alone when that isn't known. */
  walkAlias(read: AliasRead | undefined, name: string, value: string, command: Command, state: State, ctx: Context, call: Call): void {
    const word = command.name!;
    const head = ctx.source.slice(command.pos, word.pos);
    // Text the analysis can't read word by word is parsed as the alias's alone, its commands' words looked up then.
    const {
      text: body,
      rest,
      expanding,
      values,
    } = read ?? {
      text: value,
      rest: word.end,
      expanding: [{ name, start: 0, end: value.length }],
      values: [value],
    };
    const text = head + body + ctx.source.slice(rest, command.end);
    const moved = (pos: number) => (pos <= word.pos ? Math.max(0, pos - command.pos) : head.length + body.length + Math.max(0, pos - rest));
    // An alias whose text the command word is in is read through all of what replaced it.
    const outer = ctx.expanding
      .filter((alias) => alias.start <= word.pos && word.pos < alias.end)
      .map((alias) => ({ name: alias.name, start: moved(alias.start), end: moved(alias.end) }));
    const inner = {
      ...ctx,
      source: text,
      outer: call.span,
      nesting: [...ctx.nesting, `alias ${name}`],
      depth: ctx.depth + 1,
      settled: read ? head.length + body.length : 0,
      after: lineAfter(ctx, command.end),
      expanding: [
        ...expanding.map((alias) => ({ name: alias.name, start: head.length + alias.start, end: head.length + alias.end })),
        ...outer,
      ],
    };
    // A here-document the alias's text opens has the lines after the command as its body, which the parser read as
    // commands: a `<<` among them can hide the rest of the script.
    if (values.some((text) => unclosed(this.parse(text))))
      this.finding(ctx, 'parse-error', `An alias opens a here-document, whose body the parser read as commands`, call.span);
    const parsed = this.parse(text);
    // No command where one has to be (`x | e`, `if e`): Bash reads on into the next line for it.
    const needed = /(\||&&|!|\b(if|then|else|elif|while|until|do|time))\s*$/.test(ctx.source.slice(0, command.pos));
    if (needed && parsed.commands.length === 0)
      this.finding(ctx, 'unknown-alias', `\`${name}\` is an alias with no command where one is needed`, call.span);
    this.script(parsed, state, inner, ctx.aliases);
  }

  /**
   * What Bash reads for the alias `name` in place of the command word, and the command's words after it, as long as it
   * may look one up: the text (each word it expanded replaced by the alias's), and where it got to in the source.
   *
   * Bash reads an alias's text as input of its own, and doesn't expand that alias again until it has finished reading it
   * (`expanding`). It looks a word up where a command starts, or after it finished reading a text that ends in a blank,
   * until a word that isn't an alias. A quoted word isn't looked up, and leaves that as it was. At the end of a text
   * whose last character isn't a blank, Bash reads one space more before it finishes it, but not again until it has
   * finished one: a word another alias's text ends with, read from that space, is looked up after its text is finished,
   * with the next word checked or not by how that text ended. `undefined` with a finding for text the analysis doesn't
   * read as Bash does.
   */
  readAlias(name: string, value: string, command: Command, state: State, ctx: Context, call: Call): AliasRead[] {
    const read = this.readAliasAs(false, name, value, command, state, ctx, call);
    if (!read) return [];
    const modern = this.readAliasAs(true, name, value, command, state, ctx, call);
    // A text's extra space, and a word of the command read but not replaced, are the same command.
    const whole = (one: AliasRead) => (one.text + ctx.source.slice(one.rest, command.end)).replaceAll(/[ \t]+/g, ' ').trim();
    if (modern?.past === true && !read.past)
      this.finding(ctx, 'unknown-alias', `\`${name}\` is an alias whose text ends in a blank, past the command`, call.span);
    if (modern) return whole(modern) === whole(read) ? [read] : [read, modern];
    this.finding(
      ctx,
      'unknown-alias',
      `\`${name}\` is an alias whose text Bash 5.3 reads in a way the analysis doesn't follow: the aliases it expands aren't known`,
      call.span,
    );
    return [];
  }

  /**
   * `readAlias` as one Bash reads it. Bash 5.3 (`modern`, which reports nothing) looks the next word up when any text
   * it has just finished ends in a blank, where 5.2 goes by the last one finished; it stops looking at a `|`, `;` or
   * `&`, where 5.2 goes on past it to the word after a quoted command; and it looks up no target of `&>`.
   */
  readAliasAs(
    modern: boolean,
    name: string,
    value: string,
    command: Command,
    state: State,
    ctx: Context,
    call: Call,
  ): AliasRead | undefined {
    const { table, unknown } = ctx.aliases;
    const reading = active(ctx, command.name!.pos);
    const line = lineAfter(ctx, command.end);
    const stack: { name: string; text: string; expand: boolean; index: number; spaced: boolean; start: number }[] = [];
    const expanding: Expanding[] = [];
    const values: string[] = [];
    let text = '';
    let rest = command.name!.end;
    let taken = 0;
    // Bash's parser state: the next word is looked up (PST_ALEXPNEXT), a text's extra space was read (PST_ENDALIAS).
    let next = false;
    let ending = false;
    // Where a command starts, which a redirection's target doesn't, and after which a redirection leaves it starting
    // only before an assignment.
    let start = true;
    let assigned = command.prefix.some((item) => item.type === 'Assignment');
    let target: boolean | undefined;
    // Where a reserved word is one: not after an assignment or a redirection, and `time` not after a pipe.
    let reservable = command.prefix.length === 0;
    let piped = reservable && /(^|[^|])\|&?\s*$/.test(ctx.source.slice(0, command.pos));
    let timed = false;
    // A here-document opened earlier on the line, or before the command's name, is read at the first line break in an
    // alias's text, which Bash then goes on reading.
    const lineStart = ctx.source.lastIndexOf('\n', command.name!.pos - 1) + 1;
    let heredoc = /<<(?!<)/.test(ctx.source.slice(lineStart, command.name!.pos));
    const failed = (why: string) => {
      if (modern) return undefined;
      this.finding(
        ctx,
        'unknown-alias',
        `\`${name}\` is an alias whose text ${why}: the aliases Bash expands after it aren't known`,
        call.span,
      );
      return undefined;
    };
    const push = (alias: string, value: string) => {
      stack.push({ name: alias, text: value, expand: /[ \t]$/.test(value), index: 0, spaced: false, start: text.length });
      values.push(value);
    };
    const pop = () => {
      const top = stack.pop()!;
      next = top.expand || (modern && next);
      ending = false;
      expanding.push({ name: top.name, start: top.start, end: text.length });
    };
    /** A word read: replaced by an alias's text, or read as a word of the command. What's not followed, if anything. */
    const word = (raw: string, quoted: boolean): string | undefined => {
      const key = raw.replaceAll('\\\n', '');
      // A reserved word where a command starts, but `time` not after a pipe.
      if (!quoted && reservable && target === undefined && reservedWords.has(key) && !(key === 'time' && piped)) {
        if (table.has(key)) return `has \`${key}\`, an alias named after a reserved word`;
        if (!['!', '{', '}', 'if', 'then', 'else', 'elif', 'fi', 'while', 'until', 'do', 'done', 'time'].includes(key))
          return `has \`${key}\``;
        // In POSIX mode a reserved word isn't looked up at all; otherwise it is, and isn't an alias.
        if (next && state.posix === undefined) return `has \`${key}\` after a blank, which POSIX mode reads otherwise`;
        if (state.posix === false) next = false;
        timed = key === 'time';
        assigned = false;
        piped = false;
        return undefined;
      }
      if (!quoted && timed && (key === '-p' || key === '--')) return undefined;
      timed = false;
      if (!quoted && (next || start)) {
        const alias = table.get(key);
        if (alias && !reading.includes(key) && !stack.some((text) => text.name === key)) {
          if (alias.value === undefined || alias.maybe)
            return `has \`${key}\`, which may be an alias, or one whose value is only known at run time`;
          if (values.length > this.maxDepth * 4) return 'expands more aliases than the analysis follows';
          // Bash has read the character after the word already, and may hand it back before the alias's text: with
          // `alias v=q q='e>' e=echo`, `v ls z` is `> echo ls z`.
          const inside = stack.at(-1);
          if (inside && /^&?[<>]/.test(inside.text.slice(inside.index, inside.index + 2)))
            return `has the alias \`${key}\` right before a redirection, which Bash may read first`;
          text = text.slice(0, text.length - raw.length);
          push(key, alias.value);
          return undefined;
        }
        if (!alias && unknown && !modern) this.finding(ctx, 'unknown-alias', `\`${key}\` may be an alias defined at run time`, call.span);
      }
      if (!quoted) next = false;
      // Where a command starts but a reserved word isn't one (`x | time`, `x=1 if`): a command, as the parser reads it.
      if (!quoted && start && target === undefined && reservedWords.has(key)) text = `${text.slice(0, text.length - raw.length)}\\${raw}`;
      reservable = false;
      piped = false;
      if (target !== undefined) {
        start = target && !assigned;
        target = undefined;
      } else if (start && assignmentWord(raw)) {
        assigned = true;
      } else {
        start = false;
      }
      return undefined;
    };
    /** A redirection's operator read: `<` and `>` stop the lookup, and its target is no command. */
    const redirection = (operator: string) => {
      const bare = operator.replace(/^(\d+|\{\w+\})/, '');
      if (modern || bare.startsWith('<') || bare.startsWith('>')) next = false;
      if (bare === '<<' || bare === '<<-') heredoc = true;
      target = start;
      start = false;
      reservable = false;
      piped = false;
      timed = false;
    };
    push(name, value);
    while (stack.length > 0 || next) {
      const top = stack.at(-1);
      if (!top) {
        // Back in the command as written, on its next word.
        const arg = command.suffix[taken++];
        if (!arg) break;
        if (arg.type === 'Word' || arg.type === 'Assignment') {
          const scanned = scanWord(arg.text, 0);
          if (scanned?.end !== arg.text.length) return failed(`ends in a blank before \`${arg.text}\``);
          text += ctx.source.slice(rest, arg.end);
          rest = arg.end;
          const why = word(arg.text, scanned.quoted);
          if (why) return failed(why);
          continue;
        }
        const to = arg.type === 'HereDoc' ? arg.delimiter : arg.target;
        if (!to) return failed(`ends in a blank before a redirection`);
        redirection(ctx.source.slice(arg.pos, to.pos).trim());
        text += ctx.source.slice(rest, to.end);
        rest = to.end;
        const scanned = scanWord(to.text, 0);
        if (scanned?.end !== to.text.length) return failed(`ends in a blank before \`${to.text}\``);
        const why = word(to.text, scanned.quoted);
        if (why) return failed(why);
        continue;
      }
      if (top.index >= top.text.length + (top.spaced ? 1 : 0)) {
        if (!top.spaced && !ending && /[^ \t\n;&|()<>]$/.test(top.text)) {
          top.spaced = true;
          ending = true;
        } else {
          pop();
        }
        continue;
      }
      const from = top.index < top.text.length ? top.text.slice(top.index) : ' ';
      const c = from[0]!;
      if (c === ' ' || c === '\t') {
        text += c;
        top.index++;
        continue;
      }
      if (c === '\n') {
        if (heredoc) return failed('opens a here-document and ends a line');
        if (target !== undefined) return failed('has a redirection with no target');
        text += c;
        top.index++;
        next = false;
        // A pipe still waiting for its command keeps `time` from being a reserved word past the line's end.
        piped &&= start;
        start = true;
        assigned = false;
        reservable = true;
        continue;
      }
      if (c === '#') {
        // A comment runs to the end of the line, past the end of the texts it's in, with no space read after them.
        let inside = stack.at(-1);
        while (inside && !inside.text.includes('\n', inside.index)) {
          text += inside.text.slice(inside.index);
          pop();
          inside = stack.at(-1);
        }
        if (inside) {
          const end = inside.text.indexOf('\n', inside.index);
          text += inside.text.slice(inside.index, end);
          inside.index = end;
          continue;
        }
        if (/\S/.test(line)) return failed('has a comment, which runs on past the command');
        rest = command.end;
        next = false;
        break;
      }
      const operator = /^[<>]\(/.test(from)
        ? undefined
        : (/^(?:\d+|\{[A-Za-z_]\w*\})?(?:&>>?|<<<|<<-?|<>|<&|>>|>&|>\||[<>])/.exec(from) ?? /^(?:;;&?|;&|&&|\|\||\|&|[;&|()])/.exec(from));
      if (operator) {
        const [op] = operator;
        if (from.startsWith('((')) return failed('has `((`');
        if (op.startsWith(';;') || op === ';&') return failed(`has \`${op}\``);
        if (target !== undefined) return failed('has a redirection with no target');
        text += op;
        top.index += op.length;
        if (/[<>]/.test(op)) {
          redirection(op);
        } else if (op === '(' && !start) {
          return failed('has a parenthesis after a word');
        } else {
          if (modern) next = false;
          start = true;
          assigned = false;
          timed = false;
          reservable = true;
          piped = op === '|' || op === '|&';
        }
        continue;
      }
      const scanned = scanWord(top.text, top.index);
      if (!scanned || scanned.end === top.index) return failed('has a word the analysis does not read as Bash does');
      const raw = top.text.slice(top.index, scanned.end);
      text += raw;
      top.index = scanned.end;
      if (scanned.end === top.text.length) {
        if (raw.endsWith('\\')) return failed('ends in a backslash');
        if (ending) {
          pop();
        } else {
          top.spaced = true;
          ending = true;
        }
      }
      const why = word(raw, scanned.quoted);
      if (why) return failed(why);
    }
    // Bash looks the next word up still, past the command: one in the next command on the line, after its first.
    // That one is looked up anyway when it's a word that isn't an alias, or one whose text starts with such a word.
    const firstWord = (code: string) => /^[\s;&|()]*([^\s;&|()<>]+)/.exec(code.replace(/(^|\s)#.*/, ''))?.[1];
    const plainWord = (word: string | undefined) =>
      word !== undefined && /^[\w./:@%+,=-]+$/.test(word) && !reservedWords.has(word) && !table.has(word);
    const first = firstWord(line);
    const aliased = first === undefined ? undefined : table.get(first)?.value;
    const past = next && first !== undefined && !plainWord(first) && !(aliased !== undefined && plainWord(firstWord(aliased)));
    if (past && !modern)
      this.finding(ctx, 'unknown-alias', `\`${name}\` is an alias whose text ends in a blank, past the command`, call.span);
    return { text, rest, expanding, values, past };
  }

  builtin(name: string, argv: Arg[], state: State, ctx: Context, call: Call): void {
    // A callback's arguments reach a builtin as they do a program: `compgen -C eval 'code'` evaluates the word.
    const args = this.withAppended(argv.slice(1), ctx, call);
    const values = args.map((arg) => (arg.kind === 'static' ? arg.value : undefined));
    const effects: Effect[] = [];
    const historyWrites: Arg[] = [];
    switch (name) {
      case 'command': {
        let i = 0;
        let lookupOnly = false;
        for (; i < args.length && values[i]?.startsWith('-') && values[i] !== '-'; i++) {
          if (values[i] === '--') {
            i++;
            break;
          }
          if (/[vV]/.test(values[i]!)) lookupOnly = true;
        }
        if (!lookupOnly && i < args.length)
          return this.dispatch(args.slice(i), state, ctx, { ...call, command: undefined, noFunctions: true });
        break;
      }
      case 'builtin': {
        const rest = values[0] === '--' ? args.slice(1) : args;
        const target = rest[0]?.kind === 'static' ? rest[0].value : undefined;
        if (target && builtins.has(target)) return this.builtin(target, rest, state, ctx, call);
        break;
      }
      case 'exec': {
        // `-a name` and `-l` (`-name`) start the program under another name, which some act on (`pgrep` as `pkill`,
        // `git` as `git-branch`): what it does is then only known at run time.
        const { options, rest, dynamic, bad } = getopt(values, 'cla:');
        if (bad) break;
        const command = values[rest];
        const named = options.find(([letter]) => letter === 'a')?.[1];
        const renamed =
          dynamic ||
          options.some(([letter]) => letter === 'l') ||
          (options.some(([letter]) => letter === 'a') &&
            (named === undefined ||
              command === undefined ||
              basename(named) !== basename(command) ||
              // A path in the name is where some look for their own files: stdbuf preloads `libstdbuf.so` from beside it.
              (named.includes('/') && named !== command)));
        if (renamed && rest < args.length)
          this.finding(ctx, 'loads-code', 'exec starts a program under another name, which it may act on', call.span);
        if (rest < args.length) {
          return this.dispatch(
            args.slice(rest),
            state,
            { ...ctx, externalOnly: true },
            { ...call, command: undefined, ...(renamed ? { unplaced: true as const } : {}) },
          );
        }
        break;
      }
      case 'jobs': {
        // `jobs -x` runs the rest as a command in this shell, functions and builtins too, with each jobspec (`%1`) among
        // its words replaced by a process group.
        const { options, rest, dynamic, bad } = getopt(values, 'lpnxrs');
        if (dynamic)
          this.finding(ctx, 'dynamic-command', '`jobs` has an option only known at run time, which may be -x and run a command', call.span);
        if (bad || !options.some(([letter]) => letter === 'x') || rest >= args.length) break;
        const words = args
          .slice(rest)
          .map((arg) => (arg.kind === 'static' && arg.value.startsWith('%') ? dynamicArg(arg.value, 'arithmetic', false, '') : arg));
        return this.dispatch(words, state, ctx, { ...call, command: undefined });
      }
      case 'eval': {
        // What a callback appends is code too, after the words written, which are walked as they are.
        const own = args.at(-1) === appended ? args.slice(0, -1) : args;
        const text = joinStatic(values[0] === '--' ? own.slice(1) : own);
        if (text === undefined || own !== args) this.finding(ctx, 'dynamic-script', 'eval runs a string only known at run time', call.span);
        // Its redirections are opened first, with no code or empty code too (`eval >f`), and the code runs with them,
        // as a group's does: `eval 'echo x' >f` writes f, and `eval cat <.env` prints it.
        if (call.writes.length > 0 || call.reads.length > 0)
          this.emit(ctx, call, ':', 'builtin', [{ kind: 'static', value: ':' }], emptyParsed());
        const files = { writes: [...ctx.writes, ...call.writes], reads: [...ctx.reads, ...call.reads] };
        if (text !== undefined) this.code(text, state, ctx, call, 'eval', false, false, files);
        return;
      }
      case '.':
      case 'source':
        // What it runs isn't seen, nor where it leaves the shell.
        effects.push('exec:file');
        state.cwd = undefined;
        state.failedCwd = undefined;
        break;
      case 'break':
      case 'continue': {
        // `break n` leaves n loops (all, past the outermost); one Bash refuses (`break 0`) or only known at run
        // time may leave any of them.
        const count = values.length === 0 ? 1 : values.length === 1 && /^\d+$/.test(values[0] ?? '') ? Number(values[0]) : 0;
        const targets = count > 0 ? [ctx.loops[Math.max(0, ctx.loops.length - count)]] : ctx.loops;
        for (const jumps of targets) if (jumps) (name === 'break' ? jumps.breaks : jumps.continues).push(clone(state));
        break;
      }
      case 'return':
        ctx.returns?.push(clone(state));
        break;
      case 'trap': {
        // `-l`, `-p` and `-P` print; `-` (an action) resets.
        if (values[0] !== '-' && values[0] !== '--' && values[0]?.startsWith('-')) break;
        const [action, ...signals] = values[0] === '--' ? args.slice(1) : args;
        // One argument resets that signal.
        if (!action || signals.length === 0) break;
        // A signal only known at run time is a slot nothing else resets.
        const slots = signals.map(
          (signal, i) => `trap:${signal.kind === 'static' ? signalName(signal.value) : `${call.span.join()}:${i}`}`,
        );
        if (action.kind === 'dynamic') {
          this.finding(ctx, 'dynamic-script', 'trap runs a string only known at run time', call.span);
        } else if (action.value === '' || action.value === '-') {
          // In a function, a reset of DEBUG or RETURN (without functrace) or ERR (without errtrace) is undone at return.
          const undone = action.value === '-' && ctx.calls.length > 0;
          for (const slot of slots) if (!undone || !/^trap:(?:DEBUG|RETURN|ERR)$/.test(slot)) state.later.delete(slot);
        } else {
          const text = action.value;
          this.later(state, slots, 'trap', text, call, (s, at) => this.code(text, s, runningAt(ctx, at), call, 'trap'));
        }
        break;
      }
      case 'alias': {
        effects.push('shell-state');
        // Options as getopt reads them: one Bash doesn't know defines nothing. After them, `-x=y` is a name too.
        const { options, rest, dynamic, bad } = getopt(values, 'p');
        if (dynamic) state.aliasesUnknown = true;
        if (dynamic || bad) break;
        // `alias -p` with no alias defined prints nothing and stops, defining none of its names (Bash 5.2).
        const printed = options.length > 0 && (state.aliasesUnknown || [...state.aliases.values()].every((alias) => alias.maybe));
        for (const arg of args.slice(rest)) {
          if (arg.kind === 'dynamic') {
            state.aliasesUnknown = true;
            continue;
          }
          const equals = arg.value.indexOf('=');
          // A name with `/`, an expansion, a quote or a metacharacter is one Bash refuses.
          if (equals <= 0 || /[/$`'"\\\s()<>;&|]/.test(arg.value.slice(0, equals))) continue;
          const name = arg.value.slice(0, equals);
          // Bash expands one named after a reserved word where that word starts a command (`fi`, `{`, `do`), which the
          // analysis, reading the parsed syntax, doesn't.
          if (reservedWords.has(name))
            this.finding(ctx, 'unknown-syntax', `An alias named after the reserved word \`${name}\` changes how code is read`, call.span);
          if (printed && state.aliases.has(name)) state.aliasesUnknown = true;
          state.aliases.set(name, { value: arg.value.slice(equals + 1), maybe: printed });
        }
        break;
      }
      case 'unalias': {
        effects.push('shell-state');
        const { options, rest, dynamic, bad } = getopt(values, 'a');
        // A name only known at run time may be any of them.
        if (dynamic || values.slice(rest).includes(undefined))
          for (const [name, alias] of state.aliases) state.aliases.set(name, { ...alias, maybe: true });
        if (dynamic || bad) break;
        if (options.length > 0) state.aliases.clear();
        for (const value of values.slice(rest)) if (value !== undefined) state.aliases.delete(value);
        break;
      }
      case 'shopt': {
        if (args.some((arg) => arg.kind === 'dynamic')) {
          this.anyOption(state, ctx, call);
          break;
        }
        // Options as getopt reads them (a lone - is a name); a bad one, or -s with -u, changes nothing. With -o, the
        // names are `set -o`'s.
        const { options, rest, bad } = getopt(values, 'psuoq');
        const flags = options.map(([letter]) => letter).join('');
        if (bad || (flags.includes('s') && flags.includes('u'))) break;
        if (!flags.includes('s') && !flags.includes('u')) break;
        for (const name of values.slice(rest))
          this.shellOption(flags.includes('o') ? 'set' : 'shopt', name!, flags.includes('s'), true, state, ctx, call);
        break;
      }
      case 'set':
        this.set(values, state, ctx, call);
        break;
      case 'hash':
        effects.push('shell-state');
        this.hash(values, state, ctx, call);
        break;
      case 'enable': {
        effects.push('shell-state');
        const { options, rest, dynamic, bad } = getopt(values, 'adnpsf:');
        if (bad) break;
        if (options.some(([letter]) => letter === 'f')) {
          effects.push('exec:file');
          this.finding(ctx, 'loads-code', '`enable -f` loads a builtin from a shared object', call.span);
        }
        const names = values.slice(rest);
        // A word only known at run time may be -n, or the name of any builtin, which then runs a program instead.
        if (dynamic || names.includes(undefined))
          this.finding(ctx, 'dynamic-command', '`enable` has arguments only known at run time: a builtin may run a program', call.span);

        const disabling = options.some(([letter]) => letter === 'n');
        // -p only prints, and -d removes only a builtin -f loaded: neither turns one on or off.
        if (options.some(([letter]) => letter === 'p' || letter === 'd')) break;
        // Since Bash 5.1, a name that isn't a builtin is loaded as `enable -f NAME NAME` would, from
        // BASH_LOADABLES_PATH or the working directory.
        if (!options.some(([letter]) => letter === 'f') && names.some((value) => value !== undefined && !builtins.has(value))) {
          effects.push('exec:file');
          this.finding(ctx, 'loads-code', '`enable` of a name that is no builtin loads one from a shared object', call.span);
        }
        for (const value of names) {
          if (value === undefined || !builtins.has(value)) continue;
          if (disabling) state.disabled.add(value);
          else state.disabled.delete(value);
          state.maybeDisabled.delete(value);
        }
        break;
      }
      case 'cd':
      case 'pushd': {
        if (name === 'pushd') {
          // -n only changes the stack. With no directory it swaps the top two, and `+N` or `-N` rotates it: both go
          // to a directory from earlier, which the analysis doesn't keep.
          const end = values.indexOf('--');
          const options = end === -1 ? values : values.slice(0, end);
          const operands = end === -1 ? values : values.slice(end + 1);
          // A directory put on the stack is where a later `popd` or `pushd` goes.
          if (options.includes('-n')) {
            for (const value of operands)
              if (value !== undefined && !value.startsWith('-')) enter(state, resolvePath(state.cwd, value, homeOf(state)) ?? value);
            break;
          }
          const rotates = end === -1 && operands.some((value) => value !== undefined && /^[+-]\d+$/.test(value));
          if (operands.length === 0 || rotates) {
            state.failedCwd = { cwd: state.cwd };
            state.cwd = undefined;
            break;
          }
        }
        const at = values.findIndex((value) => value === undefined || !value.startsWith('-') || value === '-' || value === '--');
        const index = values[at] === '--' ? at + 1 : at;
        const target = index === -1 ? undefined : values[index];
        const arg = index === -1 ? undefined : args[index];
        // Physically (-P, `set -P`; the last of -L and -P counts), the directory is where symlinks lead, and `..` leaves
        // that, not the symlink; with cdable_vars, a name that's no directory is a variable holding one.
        const letters = (at === -1 ? values : values.slice(0, at)).join('').replace(/[^LP]/g, '');
        const physical = letters === '' ? option(state, 'physical') : letters.endsWith('P');
        // A CDPATH, from the environment too, is searched first for a name that isn't absolute or `./`/`../`.
        const cdpath = state.vars.get('CDPATH');
        const searched = cdpath !== undefined && !(cdpath.kind === 'static' && cdpath.value === '');
        const elsewhere =
          arg?.kind === 'static' &&
          ((physical !== false && arg.value.split('/').includes('..')) ||
            (option(state, 'cdable_vars') !== false && /^[A-Za-z_]\w*$/.test(arg.value)) ||
            (searched && !/^(\/|\.\.?(\/|$))/.test(arg.value)));
        // It fails on a directory that isn't there, and the shell stays where it was. Through a nameref, setting PWD or
        // OLDPWD may fail after it moved, and so may printing where it went, which `cd -` and a directory found through
        // CDPATH or cdable_vars do (`cd - >&-`): an argument only known at run time may be one of those.
        const named = state.refs.has('PWD') || state.refs.has('OLDPWD');
        const announces =
          (arg !== undefined && arg.kind !== 'static') ||
          target === '-' ||
          (arg?.kind === 'static' &&
            ((option(state, 'cdable_vars') !== false && /^[A-Za-z_]\w*$/.test(arg.value)) ||
              (searched && !/^(\/|\.\.?(\/|$))/.test(arg.value))));
        const from = state.cwd;
        // Where it stays if it fails, for what's read once the directory is no longer known.
        if (from !== undefined) enter(state, from);
        state.failedCwd = { cwd: named || announces ? undefined : from };
        const logical =
          index === -1
            ? (homeOf(state) ?? '~')
            : arg?.kind === 'static' && target !== '-' && !elsewhere
              ? resolvePath(state.cwd, arg.value, homeOf(state))
              : undefined;
        // Where symlinks lead is known from the files, if at all.
        const real =
          physical === false || logical === undefined ? logical : logical.startsWith('/') ? this.files?.physical(logical) : undefined;
        state.cwd = physical === undefined && real !== logical ? undefined : real;
        // Logically, a `..` path that isn't there is tried again as the kernel reads it: up from where a symlink leads.
        const given = arg?.kind === 'static' ? arg.value : undefined;
        const home = homeOf(state);
        if (logical !== undefined) {
          enter(state, logical);
        } else if (target === '-') {
          const old = state.vars.get('OLDPWD');
          if (old?.kind === 'static') enter(state, old.value);
        } else if (arg?.kind === 'static') {
          // A relative name from a directory that's no longer known is under one of those entered before, or wherever
          // the shell is; and a variable's name, with cdable_vars, is the directory it holds.
          if (/^[/~]/.test(arg.value)) {
            enter(state, resolvePath(from, arg.value, home) ?? arg.value);
          } else {
            // From a guess too, three deep (`cd ~; cd .config; cd gcloud`), and no further, so that a loop of them settles.
            const reached = [...state.entered];
            for (const entry of reached) {
              if (entry === anywhere) continue;
              const marks = /^(\?\/)*/.exec(entry)![0];
              if (marks.length >= guess.length * 3) continue;
              const dir = entry.slice(marks.length);
              enter(state, marks + guess + (resolvePath(dir, arg.value, home) ?? `${dir}/${arg.value}`));
            }
            enter(state, guess + arg.value);
          }
          const held = /^[A-Za-z_]\w*$/.test(arg.value) ? state.vars.get(arg.value) : undefined;
          if (held?.kind === 'static') enter(state, resolvePath(from, held.value, home) ?? held.value);
        } else if (arg?.kind === 'dynamic' && arg.reason === 'glob' && arg.pattern !== undefined) {
          enter(state, resolvePath(from, arg.pattern, home) ?? arg.pattern);
        }
        // Bash looks before each `..` too: with `lnk/../deep/..`, a `deep` that isn't beside the link sends it the
        // kernel's way, though the folded path is there.
        if (physical === false && given?.split('/').includes('..') && logical?.startsWith('/')) {
          const parts = given.split('/');
          // Up to the first `..` the folded path is the kernel's, and there or not for both.
          const folded = parts.indexOf('..');
          const before = parts.flatMap((part, at) =>
            part === '..' && at > folded ? [resolvePath(from, parts.slice(0, at).join('/'), homeOf(state))] : [],
          );
          const there = [...before, logical].map((path) =>
            path === undefined || !this.files || this.changed(path, ctx, 'links') === true ? undefined : this.files.realpath(path),
          );
          // Before a `..` Bash wants a directory: a file of that name sends it the kernel's way too.
          before.forEach((path, at) => {
            if (path === undefined || there[at] === null || there[at] === undefined) return;
            const listed = this.files!.readDirectory(path);
            if (typeof listed !== 'object' || listed === null) there[at] = listed;
          });
          const missing = there.indexOf(null);
          const unknown = there.indexOf(undefined);
          if (missing !== -1 && (unknown === -1 || missing < unknown)) {
            state.cwd = this.openedPath(from, given, homeOf(state));
          } else if (unknown !== -1 && (this.files || before.length > 0)) {
            // Which way it went isn't known, nor where the kernel's way leads: the shell may be anywhere.
            state.cwd = undefined;
            state.entered.add(anywhere);
          }
        }
        break;
      }
      case 'popd':
        state.cwd = undefined;
        break;
      case 'declare':
      case 'typeset':
      case 'local':
      case 'export':
      case 'readonly': {
        // Outside a function, `local` is an error that changes nothing.
        if (name === 'local' && ctx.calls.length === 0) break;
        // Options end at the first name, as getopt reads them, and one Bash doesn't know changes nothing. `export` and
        // `readonly` take no `+` options: `export +i x=1` refuses `+i` as a name and goes on to export x.
        const marks = name === 'export' || name === 'readonly' ? /^-./ : /^[-+]./;
        const end = values.findIndex((value) => value === undefined || value === '--' || !marks.test(value));
        const options = end === -1 ? values : values.slice(0, end);
        const known = name === 'export' || name === 'readonly' ? /^-[aAfnp]+$/ : /^[-+][aAfFgiIlnprtuxc]+$/;
        if (!options.every((option) => known.test(option!))) break;
        const unknown = end === -1 ? undefined : args[end];
        if (unknown?.kind === 'dynamic' && /^([-+]|$)/.test(unknown.prefix)) {
          // A word only known at run time that may be an option: one Bash rejects changes nothing, another gives the
          // names after it any attribute (a nameref, an integer, a case). It may be a name and value itself, of any
          // variable, and unquoted, several words: options and names, all unseen.
          const attributes = `${name} has arguments only known at run time, which may give a variable any attribute`;
          if (unknown.split) this.finding(ctx, 'dynamic-script', attributes, call.span);
          // It may be `-`, which saves the options.
          if (name === 'local') saveOptions(state, true);
          this.anyVariable(state, ctx, call, `${name} may set a variable named only at run time`);
          for (const arg of args.slice(end + 1)) {
            const variable = /^[A-Za-z_]\w*/.exec(arg.kind === 'static' ? arg.value : arg.prefix)?.[0];
            if (!variable) continue;
            unknownVariable(state, variable);
            state.refs.add(variable);
          }
          break;
        }
        const flags = options.filter((value) => value?.startsWith('-')).join('');
        const off = options.filter((value) => value?.startsWith('+')).join('');
        // What a later assignment or `unset` does to one (nothing, past an error) isn't followed.
        if (name === 'readonly' || flags.includes('r'))
          this.finding(ctx, 'sensitive-variable', `${name} makes a name read-only, which later changes leave as it is`, call.span);
        // In a function, `local` and `declare` without -g make a variable of the call's own, unset until assigned.
        const locals = ctx.calls.length > 0 && name !== 'export' && name !== 'readonly' && !flags.includes('g');
        // -p and -F only print: `declare -p x=1` is an error that assigns nothing.
        const prints = /[pF]/.test(flags);
        for (const arg of args) {
          const text = arg.kind === 'static' ? arg.value : arg.prefix;
          // `local -` saves the `set` options, which the return puts back.
          if (name === 'local' && arg.kind === 'static' && text === '-') saveOptions(state, false);
          if (text.startsWith('-')) continue;
          // `declare 'a[$(ls)]=1'` runs `ls`: the subscript is expanded, then evaluated.
          // So does one in the known start of a word (`declare "a[\$(ls)]=$x"`); one that goes on into what's only known
          // at run time (`declare "a[$x]=1"`) may hold any code.
          const open = /^[A-Za-z_]\w*\[/.exec(text)?.[0].length;
          const close = open === undefined ? -1 : subscriptEnd(text.slice(open - 1));
          if (open !== undefined && close !== -1) this.subscript(text.slice(0, open + close), state, ctx, call);
          if (open !== undefined && close === -1 && arg.kind === 'dynamic') {
            this.finding(
              ctx,
              'dynamic-script',
              `${name} has a subscript only known at run time, which Bash expands: ${arg.text}`,
              call.span,
            );
          }
          // `y!=d` is no name to Bash, which refuses it and goes on to the next. A word only known at run time names a
          // variable only once `[` or `=` ends the name: before that, it may be any.
          // A subscript closes where its brackets do: `a[c[0]]=v`.
          const head = open !== undefined && close !== -1 ? text.slice(0, open + close) : /^[A-Za-z_]\w*/.exec(text)?.[0];
          const operator = head === undefined ? undefined : /^(\+?=|$)/.exec(text.slice(head.length))?.[1];
          const match: (readonly (string | undefined)[] & { 0: string }) | null =
            arg.kind === 'static'
              ? head !== undefined && operator !== undefined
                ? [head + operator, /^[A-Za-z_]\w*/.exec(head)![0], operator]
                : null
              : /^([A-Za-z_][A-Za-z0-9_]*)(\[|\+?=)/.exec(text);
          if (!match && arg.kind === 'static') continue;
          if (!match) {
            this.anyVariable(state, ctx, call, `${name} sets a variable named only at run time`);
            continue;
          }
          const variable = match[1]!;
          if (prints && !flags.includes('f')) {
            if (match[2]) state.vars.set(variable, { kind: 'dynamic' });
            continue;
          }
          // Bash assigns `_`, PWD and OLDPWD itself, through a nameref and with the attributes they have: `declare -n
          // _=x` makes each command's last word x's value, `declare -i _` evaluates it as arithmetic, `declare -l PWD`
          // lowers what `~+` reads.
          if (/^(_|PWD|OLDPWD)$/.test(variable) && /[niluc]/.test(flags)) {
            this.finding(
              ctx,
              'sensitive-variable',
              `${variable} is assigned by Bash itself, with the nameref or attribute ${name} gives it`,
              call.span,
            );
          }
          // An attribute given to a nameref goes to the variable it names.
          if (state.refs.has(variable) && !flags.includes('n') && /[iluc]/.test(flags + off)) {
            this.finding(
              ctx,
              'sensitive-variable',
              `${variable} may be a nameref: the attributes ${name} gives it go to another variable`,
              call.span,
            );
          }
          if (flags.includes('f')) {
            // `export -f`, `declare -fx`; `export -nf` and `declare +x -f` take it back. One that isn't defined is an
            // error, which exports nothing.
            const fn = state.functions.get(variable);
            if ((name === 'export' && flags.includes('n')) || off.includes('x')) {
              state.exportedFunctions.delete(variable);
              state.maybeExportedFunctions.delete(variable);
            } else if (fn && (name === 'export' || flags.includes('x'))) {
              if (fn.maybeUndefined && !state.exportedFunctions.has(variable)) state.maybeExportedFunctions.add(variable);
              else if (!fn.maybeUndefined) state.maybeExportedFunctions.delete(variable);
              state.exportedFunctions.add(variable);
              this.exportedFunction(variable, ctx, call.span);
            }
            continue;
          }
          const frame = state.frames.at(-1);
          if (locals && frame && !frame.locals.has(variable)) {
            // `local PATH` leaves PATH empty in the function: commands are looked up in the working directory.
            if (sensitive.test(variable))
              this.finding(ctx, 'sensitive-variable', `${name} ${variable} unsets it inside the function`, call.span);
            if (computedNumber(variable)) {
              this.finding(
                ctx,
                'dynamic-arithmetic',
                `${name} ${variable} is an ordinary variable after, which arithmetic evaluates`,
                call.span,
              );
            }
            // Maybe local already, it may keep the value it has, and what the return puts back is only known at run time.
            const already = frame.unknown.has(variable);
            if (!already) {
              frame.locals.add(variable);
              // A temporary value around this very command (`X=ls declare -x X`) isn't what the return puts back.
              const own = ctx.kept?.calls === ctx.calls && ctx.kept.depth === ctx.depth && ctx.kept.before.has(variable);
              frame.outer.set(variable, {
                value: own ? ctx.kept!.before.get(variable) : state.vars.get(variable),
                exported: state.exported.has(variable),
                integers: state.integers.has(variable),
                maybeIntegers: state.maybeIntegers.has(variable),
                cased: state.cases.has(variable),
                case: state.cases.get(variable),
              });
            }
            // Unset in the shell, while what it starts still sees an exported value from outside. With
            // localvar_inherit (or -I), it starts with the value and attributes it had outside.
            const inherit = already || ctx.temporary?.has(variable) ? undefined : flags.includes('I') || option(state, 'localvar_inherit');
            const outside = state.vars.get(variable);
            const own: Value = state.exported.has(variable) ? { kind: 'dynamic' } : { kind: 'static', value: '' };
            state.vars.set(variable, inherit === false ? own : inherit && outside ? outside : { kind: 'dynamic' });
            if (inherit === false) state.integers.delete(variable);
            if (inherit === false) state.maybeIntegers.delete(variable);
            else if (inherit === undefined && state.integers.has(variable)) state.maybeIntegers.add(variable);
            if (inherit === false) state.cases.delete(variable);
            else if (inherit === undefined && state.cases.has(variable)) state.cases.set(variable, undefined);
          }
          // `export -n` and `declare +x` take the export away: what's started after doesn't get it.
          if ((name === 'export' && flags.includes('n')) || off.includes('x')) {
            state.exported.delete(variable);
            state.maybeExported.delete(variable);
          } else if (name === 'export' || flags.includes('x')) {
            state.exported.add(variable);
            state.maybeExported.delete(variable);
          }
          // A temporary value an export or read-only attribute keeps, but not `-g` with no value, nor a local the call
          // makes of it (`f() { X=ls declare -x X; }`).
          const exports =
            !locals && ((name === 'export' && !flags.includes('n')) || name === 'readonly' || (/[xr]/.test(flags) && !flags.includes('g')));
          // `declare -g` with a value sets the global under the temporary one, which is what's left after it.
          const global = flags.includes('g') && Boolean(match[2]);
          if ((exports || global) && ctx.temporary?.has(variable))
            ctx.kept?.names.set(variable, ctx.kept.depth === ctx.depth && ctx.kept.calls === ctx.calls);
          // Given to a variable that has a value, the attribute leaves that value as it is: arithmetic evaluates it.
          const held = state.vars.get(variable);
          const stale =
            flags.includes('i') &&
            !match[2] &&
            !state.integers.has(variable) &&
            held !== undefined &&
            !(held.kind === 'static' && held.value === '') &&
            !numericValue(held);
          if (flags.includes('i')) state.integers.add(variable);
          if (stale) state.maybeIntegers.add(variable);
          else if (flags.includes('i') || off.includes('i')) state.maybeIntegers.delete(variable);
          if (off.includes('i')) state.integers.delete(variable);
          // As Bash's declare: each of -u, -l and -c sets its letter and takes the other two away, each `+` takes its own
          // away, and what's set goes on before what's taken away comes off. `+u -u` and `-ul` leave none; `+l` alone
          // leaves `-u` as it is.
          const letters = ['u', 'l', 'c'] as const;
          const on = letters.filter((flag) => flags.includes(flag));
          const cleared = new Set([
            ...letters.filter((flag) => off.includes(flag)),
            ...on.flatMap((flag) => letters.filter((other) => other !== flag)),
          ]);
          const current = state.cases.get(variable);
          const after = [...new Set([...on, ...(current === undefined ? [] : [current])])].filter((flag) => !cleared.has(flag));
          // One whose letter isn't known keeps it unknown, unless something set or took every letter away.
          const unknown = state.cases.has(variable) && current === undefined && on.length === 0 && cleared.size < 3;
          if (after.length === 1) state.cases.set(variable, after[0]);
          else if (!unknown) state.cases.delete(variable);
          // With no value, declare still runs Bash's hook for POSIXLY_CORRECT: unset, it leaves POSIX mode (expand_aliases
          // off); as an array (empty, so set), it enters it. Which it does isn't followed: both are unknown after it.
          if (!match[2] && variable === 'POSIXLY_CORRECT' && name !== 'export' && name !== 'readonly') {
            maybePosix(state, true);
            maybePosix(state, false);
          }
          if (flags.includes('n') && name !== 'export' && name !== 'readonly') {
            // A nameref: its value is the name of the variable it stands for, which isn't assigned. (`export -n`
            // takes the export away.) Each read of it reads that variable, subscript and all: `a[$(ls)]` runs `ls`.
            if (match[2])
              this.nameWord(arg.kind === 'static' ? { kind: 'static', value: text.slice(match[0].length) } : arg, state, ctx, call);
            // Bash and the programs it starts read the variable under this name still: `declare -n PS4=y` makes y's
            // value the prompt, and `declare -n HOME=y` what `~` is. So it's assigned a value only known at run time.
            this.assigned(variable, { kind: 'dynamic' }, state, ctx, call, true);
            state.refs.add(variable);
            state.vars.set(variable, { kind: 'dynamic' });
            continue;
          }
          // An element (`x[1]=`, or one `export` refuses), an array (-a, -A, which Bash may refuse to convert), and
          // `(…)`, which is a list for an array, aren't followed.
          const assigned = text.slice(match[0].length);
          // A list given as a quoted word is still a list to an array: `declare -a 'B=($(ls))'` runs `ls`.
          // Bash reads it as a list only when it ends with `)` too. An indexed array's `[x]=` is arithmetic.
          if (match[2] && arg.kind === 'static' && assigned.startsWith('(') && assigned.endsWith(')') && /[$`<>[]/.test(assigned))
            this.expansions(assigned, state, ctx, call, `${name} ${variable}=(…)`, 'list');
          if (match[2] && arg.kind === 'dynamic' && text.slice(match[0].length).startsWith('('))
            this.finding(ctx, 'dynamic-script', `${name} assigns a list only known at run time, whose words Bash expands`, call.span);
          const written = call.command?.suffix.find((item): item is Word => item.type === 'Word' && item.text.startsWith(match[0]))?.text;
          const value: Value =
            match[2] === '+=' || arg.kind === 'dynamic' || match[0].includes('[') || /[aA]/.test(flags) || assigned.startsWith('(')
              ? { kind: 'dynamic' }
              : tildeExpanded({ kind: 'static', value: assigned }, written?.slice(match[0].length), state, true);
          const stored = match[2] ? this.assigned(variable, value, state, ctx, call, true) : value;
          // -g under a local of the same name changes the global, which the calls that made it local don't put back.
          const shadowed = !locals && flags.includes('g') && state.frames.some((f) => f.locals.has(variable) || f.unknown.has(variable));
          if (shadowed) {
            for (const f of state.frames) if (f.locals.delete(variable) || f.unknown.has(variable)) f.unknown.add(variable);
            state.vars.set(variable, { kind: 'dynamic' });
          } else if (match[2] || value.kind === 'dynamic') {
            state.vars.set(variable, stored);
          }
        }
        // A read-only name keeps the value it has now. One local to a call ends with the call, so its value isn't followed.
        if ((name === 'readonly' || flags.includes('r')) && !prints && !flags.includes('f')) {
          for (const arg of args) {
            const frozen = arg.kind === 'static' ? /^([A-Za-z_]\w*)(\+?=|$)/.exec(arg.value)?.[1] : undefined;
            if (frozen !== undefined && !state.frozen.has(frozen))
              state.frozen.set(frozen, (locals ? undefined : state.vars.get(frozen)) ?? { kind: 'dynamic' });
          }
        }
        break;
      }
      case 'unset': {
        // Options as getopt reads them: a bad one, or -f with -v, unsets nothing. One only known at run time may be
        // any, before names that may be either.
        const { options, rest, dynamic, bad } = getopt(values, 'fnv');
        const letters = options.map(([letter]) => letter).join('');
        if (bad || (letters.includes('f') && letters.includes('v'))) break;
        const functions = !dynamic && letters.includes('f');
        const variablesOnly = !dynamic && letters.includes('v');
        const refsThemselves = letters.includes('n');
        /** Without -v, a name that's no variable is a function's, which Bash removes instead. */
        const maybeFunction = (fn: string) => {
          const known = state.functions.get(fn);
          if (known) state.functions.set(fn, { ...known, maybeUndefined: true });
          // Defined again after, it isn't exported.
          if (state.exportedFunctions.has(fn)) state.maybeExportedFunctions.add(fn);
        };
        for (const value of values.slice(rest)) {
          if (value === undefined) {
            if (!variablesOnly) for (const fn of state.functions.keys()) maybeFunction(fn);
            if (functions) continue;
            if (state.posix !== false) state.posix = undefined;
            if (state.expandAliases !== false) state.expandAliases = undefined;
            this.anyVariable(state, ctx, call, 'unset removes a variable named only at run time');
            continue;
          }
          if (value.startsWith('-')) continue;
          // `unset 'a[$(ls)]'` runs `ls` when a is an array.
          if (!functions) this.subscript(value, state, ctx, call);
          // An element: `x[0]` of a plain variable is all of it, and `x[@]` of an array.
          const element = functions ? undefined : /^([A-Za-z_]\w*)\[/.exec(value)?.[1];
          if (element) {
            if (sensitive.test(element))
              this.finding(ctx, 'sensitive-variable', `Unsetting ${element} changes what runs or how`, call.span);
            if (state.refs.has(element) && !refsThemselves)
              this.anyVariable(state, ctx, call, `${element} may be a nameref: unsetting it unsets another variable`);
            state.vars.set(element, { kind: 'dynamic' });
            continue;
          }
          if (functions) {
            state.functions.delete(value);
            state.exportedFunctions.delete(value);
            state.maybeExportedFunctions.delete(value);
            continue;
          }
          // -n unsets a nameref itself, and leaves any other variable, or function, as it is.
          if (refsThemselves && !state.refs.has(value)) continue;
          if (!variablesOnly && !refsThemselves) maybeFunction(value);
          if (refsThemselves) state.refs.delete(value);
          else if (state.refs.has(value))
            this.anyVariable(state, ctx, call, `${value} may be a nameref: unsetting it unsets another variable`);
          if (sensitive.test(value)) this.finding(ctx, 'sensitive-variable', `Unsetting ${value} changes what runs or how`, call.span);
          // In a function, a variable that isn't its own local may be a caller's: unsetting that one shows the value
          // it hid (unless localvar_unset).
          // A caller's local it unsets is gone: an assignment after it lands outside that call, which may then put
          // back nothing.
          // Unset, a variable Bash computes (`SECONDS`, `RANDOM`) is an ordinary one: what's assigned to it is what it holds.
          if (!functions && computedNumber(value))
            this.finding(ctx, 'dynamic-arithmetic', `unset ${value} is an ordinary variable after, which arithmetic evaluates`, call.span);

          const own = state.frames.at(-1);
          const hidden = ctx.calls.length > 0 && !own?.locals.has(value);
          if (hidden) for (const frame of state.frames) if (frame !== own && frame.locals.delete(value)) frame.unknown.add(value);
          if (hidden) {
            unknownVariable(state, value);
          } else {
            state.vars.set(value, { kind: 'static', value: '' });
            // Unset, it isn't exported: assigned again, it's the shell's own.
            state.exported.delete(value);
            state.maybeExported.delete(value);
            state.integers.delete(value);
            state.maybeIntegers.delete(value);
            state.cases.delete(value);
          }
          // Bash leaves POSIX mode, turning expand_aliases off, even when it wasn't in it.
          if (!functions && value === 'POSIXLY_CORRECT') {
            state.posix = false;
            state.expandAliases = false;
          }
        }
        break;
      }
      case 'read':
      case 'getopts':
      case 'mapfile':
      case 'readarray':
      case 'printf':
      case 'wait':
        this.assigns(name, args, state, ctx, call);
        break;
      case 'test':
      case '[':
        // `-v` reads the next word as a variable's name, and a word only known at run time may be `-v`, or both.
        args.forEach((arg, i) => {
          const after = i > 0 && (values[i - 1] === '-v' || args[i - 1]!.kind === 'dynamic');
          if (after || (arg.kind === 'dynamic' && arg.split)) this.nameWord(arg, state, ctx, call);
        });
        break;
      case 'let':
        for (const arg of args) {
          if (arg.kind === 'static') this.arithmeticText(arg.value, state, ctx, arg.value, call.span);
          else this.finding(ctx, 'dynamic-arithmetic', 'let evaluates an arithmetic expression only known at run time', call.span);
        }
        break;
      case 'compgen':
      case 'complete': {
        const { options, dynamic } = getopt(values, 'abcdefgjksuvpDEIo:A:G:W:F:C:X:P:S:V:r');
        if (dynamic)
          this.finding(ctx, 'dynamic-script', `${name} has an option only known at run time, which may be a callback`, call.span);
        for (const [letter, value] of options) {
          if (letter === 'C') this.callback(value, state, ctx, call, name);
          if (letter === 'V' && name === 'compgen') this.setNamed(name, value ?? null, state, ctx, call);
          if (name !== 'compgen') continue;
          // compgen expands -W's word list, substitutions and all, and calls -F's function in the shell itself.
          if (letter === 'W' && value !== undefined) this.expansions(value, state, ctx, call, 'compgen -W');
          if (letter === 'W' && value === undefined)
            this.finding(ctx, 'dynamic-script', 'compgen -W expands a word list only known at run time', call.span);
          if (letter === 'F' && value !== undefined)
            this.dispatch([{ kind: 'static', value }], state, ctx, { ...call, command: undefined });
          if (letter === 'F' && value === undefined)
            this.finding(ctx, 'dynamic-script', 'compgen -F calls a function named only at run time', call.span);
        }
        // compgen -V may be among them, setting any variable.
        if (dynamic && name === 'compgen') this.setNamed(name, null, state, ctx, call);
        break;
      }
      case 'fc': {
        // Without -l, fc runs earlier command lines again (in an editor first, unless -s), which the analysis doesn't see.
        const { options, dynamic } = getopt(values, 'e:lnrs');
        if (dynamic || !options.some(([letter]) => letter === 'l'))
          this.finding(ctx, 'dynamic-script', 'fc runs command lines from the history again', call.span);
        break;
      }
      case 'history': {
        // -a and -w write the history to the file named, or to HISTFILE.
        const { options, rest, dynamic } = getopt(values, 'cd:anrwps');
        if (!dynamic && !options.some(([letter]) => letter === 'a' || letter === 'w')) break;
        const histfile = state.vars.get('HISTFILE');
        const unknown: Arg = { kind: 'dynamic', text: '$HISTFILE', reason: 'variable', split: false, prefix: '' };
        // A clean shell has no HISTFILE, and `history` then writes nothing.
        if (dynamic) historyWrites.push(unknown);
        else if (args[rest]) historyWrites.push(args[rest]);
        else if (histfile?.kind === 'dynamic') historyWrites.push(unknown);
        else if (histfile?.value) historyWrites.push({ kind: 'static', value: histfile.value });
        break;
      }
    }
    const parsed = normalize(this.withAppended(args, ctx, call), specFor(name));
    for (const effect of effects) parsed.effects.add(effect);
    if (name === '.' || name === 'source') parsed.reads.push(...args.slice(0, 1));
    if (historyWrites.length > 0) {
      parsed.writes.push(...historyWrites);
      parsed.effects.add('fs:write');
    }
    this.emit(ctx, call, name, 'builtin', argv, parsed);
    this.gitWrites(parsed.writes, ctx, call);
    this.wrote(parsed.writes, call, 'contents');
  }

  /**
   * A builtin sets a variable by name to something only known at run time; `null` for a name only known at run time,
   * which may be any variable.
   */
  setNamed(name: string, variable: string | null | undefined, state: State, ctx: Context, call: Call, numeric = false): void {
    if (variable === null) return this.anyVariable(state, ctx, call, `${name} sets a variable named only at run time`);
    if (!variable) return;
    this.subscript(variable, state, ctx, call);
    const base = variable.replace(/\[.*$/, '');
    state.vars.set(base, this.assigned(base, { kind: 'dynamic', ...(numeric ? { numeric } : {}) }, state, ctx, call, true));
  }

  /** Builtins that set variables from input (`read`, `mapfile`, `printf -v`, `wait -p`): those become dynamic. */
  assigns(name: string, args: Arg[], state: State, ctx: Context, call: Call): void {
    const values = args.map((arg) => (arg.kind === 'static' ? arg.value : undefined));
    const set = (variable: string | null | undefined) => this.setNamed(name, variable, state, ctx, call);
    const named = (i: number) => (args[i]?.kind === 'dynamic' ? null : values[i]);
    if (name === 'printf' || name === 'wait') {
      // A word only known at run time may be `-v NAME` (`-vNAME` too): the format, then, is the next.
      const { options, dynamic } = getopt(values, name === 'printf' ? 'v:' : 'fnp:');
      if (dynamic) set(null);
      for (const [letter, value] of options) if (letter === 'v' || letter === 'p') set(value ?? null);
      return;
    }
    if (name === 'getopts') {
      // It sets OPTARG and OPTIND too, through a nameref if either is one.
      set(named(1));
      set('OPTARG');
      return this.setNamed(name, 'OPTIND', state, ctx, call, true);
    }
    const { options, rest, dynamic, bad } = getopt(values, name === 'read' ? 'Eersa:d:i:n:N:p:t:u:' : 'd:u:n:O:tC:c:s:');
    if (bad) return;
    if (dynamic && name !== 'read')
      this.finding(ctx, 'dynamic-script', `${name} has an option only known at run time, which may be a callback`, call.span);
    for (const [letter, value] of options) {
      if (letter === 'C') this.callback(value, state, ctx, call, name);
      if (letter === 'a') set(value ?? null);
    }
    const positionals = values.slice(rest).map((_, i) => named(rest + i));
    if (name === 'read') (positionals.length > 0 ? positionals : ['REPLY']).forEach(set);
    else set(positionals[0] === undefined ? 'MAPFILE' : positionals[0]);
  }

  /**
   * The code `-C` gives `mapfile`, `compgen` or `complete`, run with arguments appended: by `mapfile` as `eval` runs
   * code, by the others as a substitution.
   */
  callback(code: string | undefined, state: State, ctx: Context, call: Call, name: string): void {
    if (code === undefined) {
      this.finding(ctx, 'dynamic-script', `${name} -C runs a string only known at run time`, call.span);
    }
    // mapfile runs its callback in the shell itself, any number of times; compgen in a subshell.
    else if (name === 'mapfile') {
      const before = clone(state);
      settle(state, [clone(state), this.branch(state, ctx, (s, c) => this.code(code, s, c, call, `${name} -C`, true, false))]);
      // Run again, what it changes changes again: `cd ..` may be any number of levels up.
      if (state.cwd !== before.cwd) state.cwd = undefined;
      for (const [variable, value] of state.vars) {
        const was = before.vars.get(variable);
        if (!was || !sameValue(was, value)) state.vars.set(variable, { kind: 'dynamic' });
      }
    } else {
      this.code(code, clone(state), ctx, call, `${name} -C`, true, true);
    }
  }

  /**
   * `set`, as far as it changes the options `shellOption` knows. Bash reads the options twice. First as getopt does,
   * with `-o` taking the rest of its word, or the next word unless that looks like an option: a bad letter there makes
   * `set` change nothing. Then one at a time, `-o` taking the next word as an option's name (unless it looks like an
   * option: then it lists them): a bad letter or name stops there, and what came before stays.
   */
  set(values: (string | undefined)[], state: State, ctx: Context, call: Call): void {
    const unknown = () => this.anyOption(state, ctx, call);
    const option = (value: string | undefined) => value === undefined || (/^[-+]./.test(value) && value !== '--');
    for (let i = 0; i < values.length && option(values[i]); i++) {
      const value = values[i];
      if (value === undefined) return unknown();
      const at = value.indexOf('o');
      if (/[^abefhkmnptuvxBCEHPTo]/.test(value.slice(1, at === -1 ? undefined : at))) return;
      if (at !== value.length - 1) continue;
      if (i + 1 < values.length && values[i + 1] === undefined) return unknown();
      if (i + 1 < values.length && !/^[-+]/.test(values[i + 1]!)) i++;
    }
    // Builds differ (Git Bash has `igncr`): an option name this doesn't know may make `set` stop.
    let sure = true;
    for (let i = 0; i < values.length && option(values[i]); i++) {
      const value = values[i]!;
      const on = value.startsWith('-');
      for (const letter of value.slice(1)) {
        if (letter !== 'o') {
          if (!'abefhkmnptuvxBCEHPT'.includes(letter)) return;
          if (setLetters[letter]) this.shellOption('set', setLetters[letter], on, sure, state, ctx, call);
          continue;
        }
        const name = values[i + 1];
        if (i + 1 === values.length || /^[-+]|^$/.test(name ?? 'x')) continue;
        if (name === undefined) return unknown();
        i++;
        if (setOptions.has(name)) this.shellOption('set', name, on, sure, state, ctx, call);
        else sure = false;
      }
    }
  }

  /** History expansion turned on: a `!` in a later line may become any earlier command line (`!!`), which isn't followed. */
  historyExpansion(ctx: Context, call: Call): void {
    this.finding(ctx, 'dynamic-script', 'History expansion may run earlier command lines again', call.span);
  }

  /**
   * A shell option turned on or off by `set`, `shopt` or a shell's own options (`kind` says whose name it is), or only
   * maybe (`sure` false). Those that change how Bash reads or expands code, which the analysis doesn't follow, are
   * findings: a compatibility level, `keyword` (assignments anywhere in a command), and `braceexpand` off.
   */
  shellOption(kind: 'set' | 'shopt', name: string, on: boolean, sure: boolean, state: State, ctx: Context, call: Call): void {
    const unfollowed =
      (kind === 'shopt' && /^compat\d+$/.test(name)) || (kind === 'set' && name === 'keyword')
        ? on
        : kind === 'set' && name === 'braceexpand' && !on;
    if (unfollowed) {
      const message = `\`${name}\` ${on ? 'on' : 'off'} changes how Bash reads or expands code, which the analysis doesn't follow`;
      return this.finding(ctx, 'unknown-syntax', message, call.span);
    }
    if (kind === 'set' && name === 'histexpand' && on) return this.historyExpansion(ctx, call);
    if (kind === 'set' && name === 'posix') return sure ? setPosix(state, on) : maybePosix(state, on);
    if (kind === 'shopt' && name === 'expand_aliases') {
      state.expandAliases = sure || state.expandAliases === on ? on : undefined;
      return;
    }
    if (followed[kind].has(name)) state.options.set(name, sure || option(state, name) === on ? on : undefined);
  }

  /** Options `set` (or `shopt`) was given that are only known at run time: any may have changed. */
  anyOption(state: State, ctx: Context, call: Call): void {
    state.expandAliases = undefined;
    state.posix = undefined;
    for (const name of [...followed.set, ...followed.shopt]) state.options.set(name, undefined);
    this.historyExpansion(ctx, call);
    this.finding(ctx, 'unknown-syntax', 'Shell options only known at run time may change how Bash reads or expands code', call.span);
  }

  /**
   * `hash [-lrt] [-p path] [-d] [name…]`: options up to the first name, as getopt reads them. `-r` empties the table
   * first; then `-p` gives each name the path, and otherwise a name is looked up on `PATH` again (`-d`: forgotten),
   * either way leaving the table. A name with a `/` is skipped, `-t` only prints, and a bad option changes nothing.
   * Words only known at run time leave unknown which names change: with a path, any command may run it.
   */
  hash(values: (string | undefined)[], state: State, ctx: Context, call: Call): void {
    const flags = new Set<string>();
    let path: string | undefined;
    let i = 0;
    for (; i < values.length; i++) {
      const value = values[i];
      if (value === undefined) return this.finding(ctx, 'dynamic-command', '`hash` has options only known at run time', call.span);
      if (value === '--') {
        i++;
        break;
      }
      if (!value.startsWith('-') || value === '-') break;
      for (let j = 1; j < value.length; j++) {
        const flag = value[j]!;
        if (!'lrtpd'.includes(flag)) return;
        flags.add(flag);
        if (flag !== 'p') continue;
        if (j + 1 < value.length) path = value.slice(j + 1);
        else if (i + 1 < values.length) path = values[++i];
        else return;
        break;
      }
    }
    const names = values.slice(i);
    if (flags.has('t')) return;
    if (flags.has('r')) {
      state.hashed.clear();
      state.hashUnknown = false;
    }
    for (const name of names) {
      if (name === undefined) {
        if (flags.has('p'))
          return this.finding(ctx, 'dynamic-command', '`hash -p` gives a path to a command named only at run time', call.span);
        for (const known of state.hashed.keys()) state.hashed.set(known, undefined);
        continue;
      }
      if (name.includes('/')) continue;
      if (flags.has('p')) state.hashed.set(name, path);
      // Bash hashes nothing for a name a function or builtin has (an entry `-p` gave stays), and one may be turned off.
      else if (state.hashed.has(name) && (builtins.has(name) || state.functions.has(name))) state.hashed.set(name, undefined);
      else state.hashed.delete(name);
    }
  }

  /** A program run from `PATH`, a path, or what `hash -p` gave the name. */
  program(argv: Arg[], state: State, ctx: Context, call: Call): void {
    const name = (argv[0] as Extract<Arg, { kind: 'static' }>).value;
    // With it in their environment, GNU programs read options only up to the first operand (`cp a b -S x` copies `-S`).
    if (state.exported.has('POSIXLY_CORRECT') && state.vars.has('POSIXLY_CORRECT'))
      this.finding(ctx, 'sensitive-variable', `POSIXLY_CORRECT changes how \`${name}\` reads its options`, call.span);
    if (!name.includes('/') && state.hashUnknown && !state.hashed.has(name)) {
      this.finding(ctx, 'loads-code', `\`${name}\` may have been given a path through BASH_CMDS`, call.span);
      return this.run(argv, state, ctx, { ...call, unplaced: true }, undefined);
    }
    if (name.includes('/') || !state.hashed.has(name)) return this.run(argv, state, ctx, call, name.includes('/') ? name : undefined);
    const path = state.hashed.get(name);
    if (path === undefined) {
      this.finding(ctx, 'loads-code', `\`${name}\` was given a path only known at run time`, call.span);
      return this.run(argv, state, ctx, { ...call, unplaced: true }, undefined);
    }
    // The path runs only when it's there: otherwise Bash looks the name up on `PATH`.
    settle(state, [
      this.branch(state, ctx, (s, c) => this.run(argv, s, c, call, path)),
      this.branch(state, ctx, (s, c) => this.run(argv, s, c, call, undefined)),
    ]);
  }

  /** `argv` run as a program, from `path` or else found on `PATH`. */
  run(argv: Arg[], state: State, ctx: Context, call: Call, path: string | undefined): void {
    const name = (argv[0] as Extract<Arg, { kind: 'static' }>).value;
    const program = path ? basename(path) : name;
    // An alias for a git command (`alias.st = status`) is read as that command, an alias in it too: the words typed
    // stay the invocation's `argv`, which is what the process is started with.
    const typed = argv;
    for (let depth = 0; program === 'git' && depth < 8; depth++) {
      const expanded = this.gitAliased(argv, state, ctx, call);
      if (!expanded) break;
      argv = expanded;
    }
    const args = this.withAppended(argv.slice(1), ctx, call);
    const parsed = normalize(args, specFor(program));
    rehearse(specFor(program), args, parsed);
    if (path && !isSystemPath(path)) parsed.effects.add('exec:file');
    // An interactive shell reads ~/.bashrc, a login shell /etc/profile and ~/.profile: code the analysis doesn't see.
    const { options } = parsed;
    if (specFor(program) === specFor('bash') && ((options['-i'] && !options['--norc']) || (options['--login'] && !options['--noprofile'])))
      this.finding(ctx, 'exec-config', `${program} runs its startup files, which the analysis doesn't see`, call.span);
    for (const entry of parsed.env) {
      // env sets a name no shell variable has (`--x=1`) too: no program reads it as one.
      const start = entry.kind === 'static' ? entry.value : entry.prefix;
      // `BASH_FUNC_name%%`, no variable's name, is a function a Bash it starts defines.
      if (start.startsWith('BASH_FUNC_'))
        this.finding(ctx, 'sensitive-variable', `${program} gives a shell it starts a function through the environment`, call.span);
      if (!assignment.test(start)) continue;
      const equals = start.indexOf('=');
      const value: Value = entry.kind === 'static' ? { kind: 'static', value: entry.value.slice(equals + 1) } : { kind: 'dynamic' };
      this.assigned(start.slice(0, equals), value, state, ctx, call, false, false);
    }
    // A program changes directory as the kernel does: `link/..` is up from where the symlink leads.
    const cwd = parsed.cwd?.kind === 'static' ? this.openedPath(call.cwd, parsed.cwd.value, call.home) : parsed.cwd ? undefined : call.cwd;
    // What it names, it names from there (`git -C ../x config --file f`): but tar, whose archive is opened from here.
    if (parsed.cwd && specFor(program) !== specFor('tar')) {
      const placed = (arg: Arg): Arg => {
        if (arg.kind !== 'static' || /^[/~]/.test(arg.value)) return arg;
        const path = cwd === undefined ? undefined : resolvePath(cwd, arg.value, call.home);
        return path === undefined ? dynamicArg('…', 'placeholder', false, '') : { kind: 'static', value: path };
      };
      parsed.writes = parsed.writes.map(placed);
      parsed.reads = parsed.reads.map(placed);
    }
    // Project code is the code of the project where the script starts: elsewhere (`npm --prefix /tmp/x test`,
    // `cd .. && cargo build`), it's another project's, from a place no one vouched for.
    // Where it really is, too: a symlink under the project (`cd link`) may lead out of it.
    const realStart = this.files && this.start.startsWith('/') ? this.files.physical(this.start) : undefined;
    const outside = (path: string | undefined) => {
      if (path === undefined || compare(path, this.start) !== true) return true;
      if (!this.files || !this.start.startsWith('/')) return false;
      const real = this.changed(path, ctx, 'links') === true ? undefined : this.files.physical(path);
      return real === undefined || realStart === undefined || compare(real, realStart) !== true;
    };
    if (parsed.effects.has('exec:project') && outside(cwd)) parsed.effects.add('exec:file');
    // What git checked out may hold anything: without files to follow, its project code is no one's.
    if (parsed.effects.has('exec:project') && program !== 'git' && !this.files && this.rewritten) parsed.effects.add('exec:file');
    if (program === 'git' && gitWritesTree.test(parsed.subcommands.join(' '))) this.rewritten = true;
    // A workspace or package another than the one here (`npm -w ../b test`, `cargo test -p b`) is another's code,
    // unless it's a path inside the project.
    const selectors = workspaces[program] ?? (program === 'cargo' ? ['--package', '--workspace', '--exclude'] : []);
    for (const value of selectors.flatMap((name) => parsed.options[name] ?? [])) {
      const path = value !== true && value.kind === 'static' && /^\.?\.?\//.test(value.value) ? value.value : undefined;
      if (path === undefined || outside(resolvePath(cwd, path, call.home))) parsed.effects.add('exec:file');
    }
    // Another repository's config and hooks are its own, whatever the command: `core.fsmonitor` runs on `git status`.
    if (program === 'git') {
      const places = ['--git-dir', '--work-tree'].flatMap((name) => parsed.options[name] ?? []);
      const elsewhere = places.some(
        (place) => place === true || outside(place.kind === 'static' ? resolvePath(cwd, place.value, call.home) : undefined),
      );
      if (outside(cwd) || elsewhere) parsed.effects.add('exec:file');
      // A command that writes the work tree writes the one it's given (`--work-tree=.git/hooks switch main`), and the
      // repository it's given.
      if (parsed.effects.has('fs:write')) {
        for (const place of [...(parsed.options['--work-tree'] ?? []), ...(parsed.options['--git-dir'] ?? [])]) {
          if (place === true) continue;
          const base = place.kind === 'static' ? place.value.replace(/\/+$/, '') : undefined;
          parsed.writes.push(dynamicArg(`${base ?? '…'}/…`, 'placeholder', false, base === undefined ? '' : `${base}/`));
        }
      }
    }
    for (const arg of parsed.loads ?? []) {
      if (!outside(arg.kind === 'static' ? resolvePath(cwd, arg.value, call.home) : undefined)) continue;
      parsed.effects.add('exec:file');
      parsed.reads.push(arg);
    }
    if (program === 'cargo' && this.configuredAbove(cwd, ctx, call)) parsed.effects.add('exec:file');
    // Which package.json scripts it runs, known before it's recorded: a name no script has is a file or a command.
    const scripts = packageManagers.has(program) ? this.packageScripts(program, cwd, parsed, ctx, call) : undefined;
    // `git checkout WORD` restores the file or directory WORD, over uncommitted changes, when no ref has that name.
    const [word] = parsed.positionals;
    if (
      program === 'git' &&
      parsed.subcommands[0] === 'checkout' &&
      parsed.positionals.length === 1 &&
      word?.kind === 'static' &&
      !parsed.options['--force'] &&
      this.checksOutPath(
        word.value,
        cwd,
        call,
        !parsed.unknownOptions.includes('--no-guess') &&
          !(parsed.options['-c'] ?? []).some(
            (value) => value === true || value.kind === 'dynamic' || /^checkout\.guess\b/i.test(value.value),
          ),
      )
    )
      (parsed.options['--force'] ??= []).push(true);
    const recorded = this.emit(ctx, call, program, 'external', argv, parsed, path);
    if (recorded && argv !== typed) recorded.argv = typed;
    // Whether the project code it runs (hooks, package scripts) was walked, along with what that code writes.
    let followed = false;
    if (program === 'git') {
      for (const config of parsed.configs) this.gitConfigEntry(config, state, ctx, call);
      const outer = this.gitCredentials;
      this.gitCredentials = false;
      followed = this.gitProject(cwd, parsed, state, ctx, { ...call, ...(recorded ? { recorded } : {}) });
      // What it prints of its config holds a credential kept there: in a config the filesystem shows, or, without
      // one, in any when it prints every entry.
      const prints = gitPrintsConfig(parsed);
      if (
        prints &&
        recorded &&
        (this.gitCredentials || this.userGitCredentials(cwd, parsed, ctx, call) || (prints === 'all' && !followed))
      ) {
        for (const effect of ctx.captured ? ['secrets:read' as const] : (['secrets:read', 'secrets:print'] as const))
          if (!recorded.effects.includes(effect)) recorded.effects.push(effect);
      }
      this.gitCredentials = outer;
    } else if (scripts) {
      // Run with `sh -c`, which expands aliases. bun runs `bash -c` where bash is on PATH, which doesn't, and finds a
      // function before a special builtin of its name: both are walked.
      for (const [name, script] of scripts.run) {
        this.dashSyntax(script, ctx, call, `${program} ${name}`);
        if (program !== 'bun') {
          this.code(script, shellState(state, cwd, 'sh'), ctx, call, `${program} ${name}`);
          continue;
        }
        // bun rewrites other package managers' commands in the text (`npm run x` is `bun run x`) before it runs it,
        // where exactly isn't followed: both are walked. What a reading runs as another did is there already.
        const before = this.analysis.invocations.length;
        const outer = this.again;
        for (const text of new Set([script, bunRewritten(script)])) {
          for (const shell of ['sh', 'bash'] as const) {
            if (this.analysis.invocations.length > before)
              this.again = new Set(this.analysis.invocations.slice(before).map((invocation) => JSON.stringify(invocation)));
            this.code(text, shellState(state, cwd, shell), ctx, call, `${program} ${name}`);
          }
        }
        this.again = outer;
      }
      followed = scripts.followed;
    } else if (program === 'ssh') {
      for (const value of parsed.options['-o'] ?? []) {
        if (value === true || value.kind === 'dynamic') {
          this.finding(ctx, 'dynamic-script', 'ssh -o contains a local command only known at run time', call.span);
        } else {
          const match = /^(?:ProxyCommand|LocalCommand|KnownHostsCommand)(?:\s+|=\s*)(.+)$/i.exec(value.value);
          if (match) this.code(match[1]!, childState(state, cwd), ctx, call, `ssh ${value.value.split(/\s/, 1)[0]}`);
        }
      }
      for (const file of parsed.options['-F'] ?? []) {
        if (file === true || file.kind === 'dynamic')
          this.finding(ctx, 'exec-config', 'ssh config file is only known at run time', call.span);
        else this.sshConfig(resolvePath(cwd, file.value) ?? file.value, cwd, state, ctx, call, new Set(), 0);
      }
    }
    const inner: Context = { ...ctx, via: [...ctx.via, program], externalOnly: true };
    const innerCall = (open: boolean): Call => ({
      ...call,
      writes: [],
      reads: [],
      command: undefined,
      noFunctions: true,
      open: open || call.open,
      cwd,
      // What a wrapper runs is found as the wrapper finds it, whatever was unknown about the wrapper's own file.
      unplaced: undefined,
      recorded: undefined,
    });
    // What a program starts is found on `PATH`: the shell's `hash -p` table isn't passed on.
    const unhashed = () => passed({ ...clone(state), hashed: new Map<string, string | undefined>(), hashUnknown: false });
    // What a wrapper puts in its command's environment (`env -i`, `-u x`, `x=`): what a shell under it sees.
    const passed = (s: State): State => {
      if (parsed.options['--ignore-environment']) {
        for (const name of s.exported) s.vars.delete(name);
        s.exported.clear();
        s.maybeExported.clear();
      }
      for (const name of parsed.options['--unset'] ?? []) {
        if (name !== true && name.kind === 'static') {
          s.vars.delete(name.value);
          s.exported.delete(name.value);
        } else {
          for (const exported of s.exported) s.maybeExported.add(exported);
        }
      }
      for (const entry of parsed.env) {
        const text = entry.kind === 'static' ? entry.value : entry.prefix;
        const equals = text.indexOf('=');
        if (equals <= 0 || !assignment.test(text)) {
          for (const exported of s.exported) s.maybeExported.add(exported);
          continue;
        }
        const name = text.slice(0, equals);
        s.vars.set(name, entry.kind === 'static' ? { kind: 'static', value: text.slice(equals + 1) } : { kind: 'dynamic' });
        s.exported.add(name);
        s.maybeExported.delete(name);
      }
      return s;
    };
    for (const nested of parsed.nested) this.dispatch(nested.argv, unhashed(), inner, innerCall(nested.open));
    for (const text of parsed.argvStrings) {
      const words = text.kind === 'static' ? resolveWords(text.value, lookupIn(state)) : undefined;
      if (words) this.dispatch(words, unhashed(), inner, innerCall(false));
      else this.finding(ctx, 'dynamic-script', `${program} runs a command line only known at run time`, call.span);
    }
    const stdin = parsed.stdinScript ? this.stdinScript(call, state) : undefined;
    if (parsed.stdinScript && !stdin) this.finding(ctx, 'dynamic-script', `${program} runs code from its standard input`, call.span);
    for (const script of stdin ? [...parsed.scripts, stdin] : parsed.scripts) {
      if (script.kind === 'dynamic') {
        this.finding(ctx, 'dynamic-script', `${program} runs code only known at run time: ${script.text}`, call.span);
        continue;
      }
      if ((program === 'flock' || program === 'script') && !systemShell(state)) {
        this.finding(ctx, 'dynamic-script', `${program} runs its code with $SHELL, which may not be sh`, call.span);
        continue;
      }
      const remote = parsed.effects.has('exec:remote');
      // Bash runs its own; anything else (`sh -c`, `watch`, `git rebase -x`) hands it to `sh`, which may be dash.
      const sh = !remote && program !== 'bash';
      const shell = remote ? freshState(undefined) : sh ? shellState(state, cwd, 'sh') : childState(state, cwd, true);
      if (!remote && specFor(program) === specFor('bash')) this.childOptions(program, parsed, state, shell, ctx, call);
      if (sh) this.dashSyntax(script.value, ctx, call, program);
      this.code(
        script.value,
        shell,
        { ...ctx, via: [...ctx.via, program], externalOnly: false, calls: [], loops: [], returns: undefined },
        call,
        remote ? `${program} (remote)` : script === stdin ? `${program} <<` : `${program} -c`,
      );
    }
    // After what it reads first: `git config k v` reads the config, then writes it.
    const edits = specFor(program)?.edits;
    // A program that names what it writes only by the kind of file writes those files where they are, and no others.
    if (edits && (parsed.effects.has('fs:write') || parsed.effects.has('fs:delete'))) this.wrotePattern(edits);

    const unknown = writesUnknown(program, parsed, followed);
    // Project code may write anything: what its spec names (`oxlint --fix src`) is its own writing too. Where a program
    // with `edits` only rewrites files of its kind, the pattern stands for what it writes; elsewhere (`tsc --outFile`)
    // it writes the file it's given, whatever its name.
    const named = edits ? parsed.writes.filter((write) => !parsed.edited?.includes(write)) : parsed.writes;
    // Git writes no `.git` in a work tree but where it makes a repository.
    const repository = program !== 'git' || /^(clone|init|worktree|submodule)?$/.test(parsed.subcommands[0] ?? '');
    this.gitWrites(parsed.writes, ctx, call);
    // `git help log` and `git log --help` show the page with man, whose groff reads macro files from the home
    // directory, and one of those may include any file (`.so ~/.ssh/id_rsa`), which is then printed.
    const manual =
      program === 'git' && (parsed.subcommands[0] === 'help' || argv.some((arg) => arg.kind === 'static' && arg.value === '--help'));
    if (manual && this.files && call.home !== undefined) {
      for (const name of [
        'an.tmac',
        'andoc.tmac',
        'an-ext.tmac',
        'doc.tmac',
        'mdoc.tmac',
        'tty-char.tmac',
        'devtag.tmac',
        'man.local',
        'mdoc.local',
      ]) {
        const macros = `${call.home === '/' ? '' : call.home}/${name}`;
        if (this.exists(macros, ctx, call) !== true) continue;
        this.finding(ctx, 'exec-config', `\`${macros}\` is read by the manual's formatter, and may include any file`, call.span);
      }
    }
    if (unknown !== 'project') this.wrote(named, call, edits ? 'contents' : writeKind(program), repository);
    if (unknown !== false) this.wroteAnything(unknown === 'project');
  }

  /**
   * The options of a shell this one starts: its own (`-o`, `+O`, set's letters), and this shell's when it exports
   * BASHOPTS or SHELLOPTS, which a starting Bash reads from its environment.
   */
  childOptions(program: string, parsed: Parsed, state: State, shell: State, ctx: Context, call: Call): void {
    shell.expandAliases = childAliases(program, parsed, shell);
    shell.posix = childPosix(program, parsed, shell);
    // An interactive shell expands history too.
    if (parsed.options['-i']) this.historyExpansion(ctx, call);
    const passed = (variable: string, on: boolean | undefined) =>
      !state.exported.has(variable) ? false : state.maybeExported.has(variable) && on !== false ? undefined : on;
    shell.expandAliases = either(shell.expandAliases, passed('BASHOPTS', state.expandAliases));
    shell.posix = either(shell.posix, passed('SHELLOPTS', state.posix));
    // POSIX mode turns expand_aliases on.
    shell.expandAliases = either(shell.expandAliases, shell.posix);
    for (const name of followed.shopt) shell.options.set(name, passed('BASHOPTS', option(state, name)));
    for (const name of followed.set) shell.options.set(name, passed('SHELLOPTS', option(state, name)));
    const named = [
      ['-o', 'set', true],
      ['+o', 'set', false],
      ['-O', 'shopt', true],
      ['+O', 'shopt', false],
    ] as const;
    for (const [flag, kind, on] of named) {
      for (const value of parsed.options[flag] ?? []) {
        if (value === true) continue;
        if (value.kind === 'dynamic') this.anyOption(shell, ctx, call);
        else this.shellOption(kind, value.value, on, true, shell, ctx, call);
      }
    }
    for (const [letter, name] of Object.entries(setLetters)) {
      if (parsed.options[`-${letter}`]) this.shellOption('set', name, true, true, shell, ctx, call);
      if (parsed.options[`+${letter}`]) this.shellOption('set', name, false, true, shell, ctx, call);
    }
  }

  /**
   * The code a shell reads from its standard input, when the command's last redirection of it is a here-document or a
   * here-string. Other input (a file, a pipe, the caller's) isn't followed, which is a finding.
   */
  stdinScript(call: Call, state: State): Arg | undefined {
    const input = call.command?.redirects.findLast((redirection) => {
      const fd = redirection.descriptor?.type === 'FileDescriptor' ? redirection.descriptor.value : undefined;
      return fd === undefined ? redirection.type !== 'Redirect' || /^<(&|>)?$/.test(redirection.operator) : fd === 0;
    });
    if (input?.type === 'HereString' && input.target) {
      const [word, ...more] = resolveWord(input.target, lookupIn(state));
      if (word?.kind === 'static' && more.length === 0) return { kind: 'static', value: `${word.value}\n` };
      return dynamicArg(input.target.text, 'substitution', false, '');
    }
    if (input?.type !== 'HereDoc') return undefined;
    const { body, delimiter, operator } = input;
    // Unquoted, a backslash quotes only `$`, `` ` ``, `\` and a newline.
    const text = delimiter?.quoted
      ? body.text
      : !body.parts
        ? body.text.replaceAll(/\\([$`\\\n])/g, (_, char: string) => (char === '\n' ? '' : char))
        : body.parts.every((part) => part.type === 'Literal')
          ? body.parts.map((part) => part.value).join('')
          : undefined;
    if (text === undefined) return dynamicArg(body.text, 'substitution', false, '');
    return { kind: 'static', value: operator === '<<-' ? text.replaceAll(/^\t+/gm, '') : text };
  }

  /** `git -c key=value`: entries that make git run commands, which are followed when they're shell code. */
  gitConfigEntry(entry: Arg, state: State, ctx: Context, call: Call): void {
    if (entry.kind === 'dynamic') return this.finding(ctx, 'exec-config', `git config only known at run time: ${entry.text}`, call.span);
    const equals = entry.value.indexOf('=');
    const key = equals < 0 ? entry.value : entry.value.slice(0, equals);
    const value = equals < 0 ? 'true' : entry.value.slice(equals + 1);
    const risk = gitConfig(key, value);
    if (!risk) return;
    this.finding(ctx, 'exec-config', `git config \`${key}\` changes what git runs`, call.span);
    if (risk.script !== undefined) {
      this.code(
        risk.script,
        childState(state, state.cwd),
        { ...ctx, via: [...ctx.via, 'git'], externalOnly: false, calls: [], loops: [], returns: undefined },
        call,
        `git ${key}`,
        true,
      );
    }
  }

  /**
   * `argv` with the alias its first word is replaced by what the alias stands for, when every config git may read
   * shows the same one: the system's, the user's, each repository's git may take from the working directory, what
   * they include, and `-c`. `undefined` otherwise, and for a shell alias (`!…`), which leaves the word unknown. Git
   * runs its own command of that name first, and then a program `git-<name>` on `PATH`: neither may be there.
   */
  gitAliased(argv: Arg[], state: State, ctx: Context, call: Call): Arg[] | undefined {
    const files = this.files;
    if (!files || call.home === undefined) return undefined;
    const word = normalize(argv.slice(1), specFor('git')).unknownSubcommand;
    const at = word === undefined ? -1 : argv.indexOf(word);
    if (word?.kind !== 'static' || at < 1) return undefined;
    // What's before it is git's own options; what's after is the command's, once it's known.
    const parsed = normalize(argv.slice(1, at), specFor('git'));
    if (parsed.unknownOptions.length > 0 || parsed.maybeOptions || parsed.positionals.length > 0) return undefined;
    const name = word.value;
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(name) || gitCommands.has(name.toLowerCase())) return undefined;
    // Options that say where the repository or git's programs are, and variables that give it config.
    if (Object.keys(parsed.options).some((option) => !['-C', '-c', '-p', '--paginate', '-P', '--no-pager'].includes(option)))
      return undefined;
    if ([...state.vars.keys()].some((variable) => variable.startsWith('GIT_'))) return undefined;
    const cwd = parsed.cwd?.kind === 'static' ? this.openedPath(call.cwd, parsed.cwd.value, call.home) : parsed.cwd ? undefined : call.cwd;
    if (!cwd?.startsWith('/')) return undefined;
    const untouched = (path: string) => this.changed(path, ctx, 'contents') === false && this.changed(path, ctx, 'links') === false;
    // No program of that name where git looks: its own directory, then `PATH`.
    const path = state.vars.get('PATH');
    if (path !== undefined && path.kind !== 'static') return undefined;
    const dirs = path === undefined ? systemPath : path.value.split(':');
    for (const dir of [...gitExecPaths, ...dirs]) {
      if (!dir.startsWith('/')) return undefined;
      for (const suffix of ['', '.exe']) {
        const program = `${dir === '/' ? '' : dir}/git-${name}${suffix}`;
        const absent = files.links ? files.realpath(program) === null : files.readFile(program) === null;
        if (!absent || !untouched(program)) return undefined;
      }
    }
    const lower = name.toLowerCase();
    const values = new Set<string>();
    let unsure = false;
    const visited = new Set<string>();
    const take = (key: string, value: string, base: string | undefined, depth: number): void => {
      const folded = key.toLowerCase();
      if (folded === 'include.path' || (folded.startsWith('includeif.') && folded.endsWith('.path'))) {
        const included = base === undefined && !/^[/~]/.test(value) ? undefined : this.openedPath(base, value, call.home);
        if (included?.startsWith('/')) load(included, depth + 1);
        else unsure = true;
      }
      // `[alias "name"] command = …` is one too, its name as written: here it's folded, and so may be another's.
      if (folded === `alias.${lower}` || folded === `alias.${lower}.command`) values.add(value);
    };
    const load = (file: string, depth: number): void => {
      if (visited.has(file)) return;
      visited.add(file);
      const text = files.readFile(file);
      if (depth > 16 || text === undefined || !untouched(file)) unsure = true;
      if (typeof text !== 'string') return;
      const config = parseGitConfig(text);
      if (config.bad) unsure = true;
      for (const entry of config.entries) take(entry.key, entry.value, file.slice(0, file.lastIndexOf('/')) || '/', depth);
    };
    const home = configHome(call);
    for (const file of ['/etc/gitconfig', ...(home === undefined ? [] : [`${home}/git/config`]), `${call.home}/.gitconfig`]) load(file, 0);
    for (const dir of this.gitDirectories(cwd, call)) {
      load(`${dir}/config`, 0);
      load(`${dir}/config.worktree`, 0);
    }
    for (const config of parsed.configs) {
      if (config.kind !== 'static') return undefined;
      const equals = config.value.indexOf('=');
      take(equals < 0 ? config.value : config.value.slice(0, equals), equals < 0 ? 'true' : config.value.slice(equals + 1), undefined, 0);
    }
    const [value] = values;
    if (unsure || values.size !== 1 || value === undefined || value.startsWith('!')) return undefined;
    const words = splitGitAlias(value);
    if (words === undefined || words.length === 0) return undefined;
    return [...argv.slice(0, at), ...words.map((each): Arg => ({ kind: 'static', value: each })), ...argv.slice(at + 1)];
  }

  /**
   * Whether the config git reads beside the repository's holds a credential (`gitCredential`): the user's, the
   * system's, and a file `--file` names, with what they include. One the analysis can't read as git does may.
   */
  userGitCredentials(cwd: string | undefined, parsed: Parsed, ctx: Context, call: Call): boolean {
    if (!this.files) return false;
    // A blob's config is in the object store, which isn't read.
    if (parsed.options['--blob']) return true;
    const visited = new Set<string>();
    const holds = (path: string) => this.gitConfigHolds(path, true, ctx, call, visited);
    const named: string[] = [];
    for (const file of parsed.options['--file'] ?? []) {
      const path = file !== true && file.kind === 'static' ? resolvePath(cwd, file.value, call.home) : undefined;
      if (path === undefined || !path.startsWith('/')) return true;
      named.push(path);
    }
    const home = [
      ...(call.home === undefined ? [] : [`${call.home}/.gitconfig`]),
      ...(configHome(call) === undefined ? [] : [`${configHome(call)}/git/config`]),
    ];
    return [...named, ...home, '/etc/gitconfig'].some(holds);
  }

  /**
   * Whether the git config at `path` holds a credential (`gitCredential`), with what it includes when git reads it
   * (`includes`). One the analysis can't read as git does may; one that isn't there doesn't.
   */
  gitConfigHolds(path: string, includes: boolean, ctx: Context, call: Call, visited = new Set<string>(), depth = 0): boolean {
    if (visited.has(path)) return false;
    if (depth > 16) return true;
    visited.add(path);
    if (this.files!.readFile(path) === null && this.changed(path, ctx, 'contents') === false) return false;
    const text = this.read(path, ctx, call);
    if (text === undefined) return false;
    // A remote in the old files under `.git/remotes` or `.git/branches` is a line with its URL.
    if (/(^|\/)\.git\/(.+\/)?(remotes|branches)\/[^/]+$/.test(path)) return gitCredential('', text);
    const { entries, bad } = parseGitConfig(text);
    if (bad) return true;
    return entries.some((entry) => {
      if (!includes || (entry.key !== 'include.path' && !(entry.key.startsWith('includeif.') && entry.key.endsWith('.path'))))
        return gitCredential(entry.key, entry.value);
      const included = /[${}]/.test(entry.value)
        ? undefined
        : this.openedPath(path.slice(0, path.lastIndexOf('/')) || '/', entry.value, call.home);
      return included === undefined || this.gitConfigHolds(included, includes, ctx, call, visited, depth + 1);
    });
  }

  /**
   * Paths an invocation reads whose secrets the filesystem shows, past their names: a git config with a credential
   * (`cat .git/config`), and, for a program that reads directories whole (`grep -r`, `rg`, `diff -r`, `git grep
   * --no-index`), a directory whose listing holds a file that holds secrets.
   */
  secretHolders(
    program: string | null,
    parsed: Parsed,
    reads: Arg[],
    realpaths: Record<string, string | null> | undefined,
    ctx: Context,
    call: Call,
  ): Set<string> {
    const held = new Set<string>();
    const cwd = call.cwd;
    if (!cwd?.startsWith('/')) return held;
    const place = (arg: Arg) => (arg.kind === 'static' ? resolvePath(cwd, arg.value, call.home) : undefined);
    const blind = program !== null && contentBlind.test(program);
    const args = blind ? [...call.reads, ...ctx.reads] : [...parsed.positionals, ...reads];
    const recursive = blind ? undefined : recursiveRead(program, parsed);
    if (args.length === 0 && !recursive) return held;
    const family = this.gitConfigFamily(cwd, call);
    const config = (path: string) => gitConfigFile.test(path) || family.has(path);
    for (const arg of args) {
      const path = place(arg);
      if (path !== undefined) {
        if (held.has(path)) continue;
        const real = realpaths?.[path];
        const named = [path, real].find((each): each is string => typeof each === 'string' && config(each));
        if (named !== undefined && this.gitConfigHolds(named, false, ctx, call)) held.add(path);
        continue;
      }
      // A name whose start is only known at run time (`"$(git rev-parse --show-toplevel)/.git/config"`): any config
      // that ends as it does.
      if (arg.kind === 'dynamic' && arg.reason !== 'glob') {
        // A `..` in what's known leaves a directory that isn't: what follows the last one is all that places it.
        const end = knownEnd(arg.text)?.replace(/^.*\/\.\.(?=\/)/s, '');
        if (end?.startsWith('/') && [...family].some((each) => each.endsWith(end) && this.gitConfigHolds(each, false, ctx, call)))
          held.add(arg.text);
        continue;
      }
      // A glob that may match a git config (`cat .git/conf*`, `tail .git/*`): what it matches, by the listings.
      if (arg.kind !== 'dynamic' || arg.reason !== 'glob' || arg.pattern === undefined) continue;
      if (resolvePath(cwd, arg.pattern, call.home) === undefined) continue;
      const pattern = this.openedPattern(cwd, arg.pattern, call.home);
      // Where a `..` in it leads isn't known: it may match anything.
      if (pattern === undefined) {
        held.add(arg.pattern);
        continue;
      }
      // What its listings show it matches: a file named as a secret, or a symlink to one (`cat *` beside `id_rsa`).
      const listed = this.files!.lists ? this.globMatches(pattern, !!call.dots) : undefined;
      if (listed?.some((path) => secretFile(path, false) || this.leadsToSecret(path))) {
        held.add(arg.pattern);
        continue;
      }
      const parts = pattern.split('/').filter(Boolean);
      // Under a directory the script copied or moved secrets into, which the listings don't show: `mv config c; cat c/*`.
      if ([...this.secretTrees].some((tree) => this.under(parts, tree))) {
        held.add(arg.pattern);
        continue;
      }
      const known = [...family, `${cwd}/.git/config`, `${cwd}/.git/config.worktree`, `${cwd}/.gitmodules`];
      const suspects = known.filter((path) => globFits(parts, path));
      // One that may reach into a `.git` is matched against the listings.
      if (parts.some((part) => /[*?[\\]/.test(part) && globRegExp(part).test('.git'))) {
        const matches = this.globMatches(pattern);
        if (matches === undefined) {
          held.add(arg.pattern);
          continue;
        }
        suspects.push(...matches.filter(config));
      }
      if (suspects.some((path) => this.gitConfigHolds(path, false, ctx, call))) held.add(arg.pattern);
    }
    for (const arg of recursive?.roots ?? []) {
      // A root by a pattern, or a loop's variable over several words, is each directory it matches.
      if (arg.kind === 'dynamic' && arg.reason === 'glob' && arg.pattern !== undefined && this.files!.lists) {
        for (const each of [arg.pattern, ...arg.pattern.split(/[ \t\n]+/)]) {
          const pattern = this.openedPattern(cwd, each, call.home);
          const matches = pattern === undefined ? undefined : this.globMatches(pattern, !!call.dots);
          const holds = (path: string) => this.listingHolds(path, true, recursive!.include, family, ctx, call, !!recursive!.ignores);
          if (matches === undefined || matches.some(holds)) held.add(arg.pattern);
        }
        continue;
      }
      const named = place(arg);
      if (named === undefined || held.has(named)) continue;
      // The directory the kernel opens: a `..` after a symlink leads up from where the symlink does.
      const path = this.openedPath(cwd, (arg as Extract<Arg, { kind: 'static' }>).value, call.home);
      if (path === undefined) {
        held.add(named);
        continue;
      }
      // An ignore file rg reads there or above that is a link to a secret: rg prints each line it can't read as a glob.
      if (recursive!.ignores) {
        for (let dir = path; ; dir = dir.slice(0, dir.lastIndexOf('/')) || '/') {
          const base = dir === '/' ? '' : dir;
          if (['.ignore', '.rgignore', '.gitignore'].some((name) => this.leadsToSecret(`${base}/${name}`))) held.add(path);
          if (dir === '/') break;
        }
      }
      // An ignore file's `!.env` lets rg read the hidden file it names.
      const hidden = recursive!.hidden || (!!recursive!.ignores && this.mayWhitelist(path, family, ctx, call));
      if (this.listingHolds(path, hidden, recursive!.include, family, ctx, call, !!recursive!.ignores)) held.add(path);
    }
    return held;
  }

  /**
   * The files git reads as config beside those `gitConfigFile` names: what the repository's at `cwd` and the user's
   * include, and where those and the user's really are (`~/.gitconfig` a symlink into dotfiles). Read as they are,
   * with no finding: one that isn't known is left out, as its name may still be one `gitConfigFile` knows.
   */
  gitConfigFamily(cwd: string, call: Call): Set<string> {
    const files = this.files!;
    const family = new Set<string>();
    const add = (path: string, depth: number): void => {
      if (family.has(path) || depth > 16) return;
      family.add(path);
      const real = files.physical(path);
      if (typeof real === 'string') family.add(real);
      const text = files.readFile(path);
      if (typeof text !== 'string') return;
      for (const entry of parseGitConfig(text).entries) {
        if (entry.key !== 'include.path' && !(entry.key.startsWith('includeif.') && entry.key.endsWith('.path'))) continue;
        const included = this.openedPath(path.slice(0, path.lastIndexOf('/')) || '/', entry.value, call.home);
        if (included !== undefined) add(included, depth + 1);
      }
    };
    const home = [
      ...(call.home === undefined ? [] : [`${call.home}/.gitconfig`]),
      ...(configHome(call) === undefined ? [] : [`${configHome(call)}/git/config`]),
    ];
    for (const path of home) add(path, 0);
    for (const dir of this.gitDirectories(cwd, call)) {
      add(`${dir}/config`, 0);
      if (!dir.endsWith('/.git')) add(`${dir}/config.worktree`, 0);
    }
    // Under a working directory that is a symlink, each by the name it has from there too (`cat *.cfg`).
    const real = files.physical(cwd);
    if (typeof real === 'string' && real !== cwd)
      for (const path of Array.from(family)) if (path.startsWith(`${real}/`)) family.add(cwd + path.slice(real.length));

    return family;
  }

  /**
   * The git directories of the repository `cwd` is in, and those git may take for it: going up from `cwd` (as written,
   * and where it really is), each `.git`, the directory a `.git` file names, and each directory that holds a `HEAD`
   * itself (a bare repository), until one git takes for certain (a `HEAD` it reads, with `objects` and `refs`). With
   * each, the one its `commondir` names and its submodules' (`modules/…`), which a `git status` above them reads.
   * `cwd`'s own `.git` always.
   */
  gitDirectories(cwd: string, call: Call): string[] {
    const files = this.files!;
    const dirs = new Set<string>();
    /** A pointer's path as git reads it: no tilde, and a line break's end stripped; with blanks stripped too, to be sure. */
    const pointed = (base: string, text: string): string[] => {
      const exact = text.replace(/[\r\n]+$/, '');
      return [...new Set([exact, exact.trim()])].flatMap((name) => {
        if (name === '') return [];
        const path = this.openedPath(base, name.startsWith('~') ? `./${name}` : name);
        return path === undefined ? [] : [path];
      });
    };
    const modules = (parent: string, depth: number): void => {
      if (depth > 4 || dirs.size > 256) return;
      for (const name of files.readDirectory(parent) ?? []) {
        const module = `${parent}/${name}`;
        // A submodule's name may be a path (`modules/libs/a`).
        if (files.readFile(`${module}/HEAD`) === null) modules(module, depth + 1);
        else take(module, depth + 1);
      }
    };
    /** Takes `gitDir`, and says whether git does for certain. */
    const take = (gitDir: string, depth = 0): boolean => {
      if (dirs.has(gitDir)) return true;
      dirs.add(gitDir);
      const shared = files.readFile(`${gitDir}/commondir`);
      const commons = typeof shared === 'string' ? pointed(gitDir, shared) : [];
      for (const common of commons) dirs.add(common);
      modules(`${commons[0] ?? gitDir}/modules`, depth);
      const head = files.readFile(`${gitDir}/HEAD`);
      const common = commons[0] ?? gitDir;
      return (
        typeof head === 'string' &&
        gitHead.test(head) &&
        typeof files.realpath(`${common}/objects`) === 'string' &&
        typeof files.realpath(`${common}/refs`) === 'string'
      );
    };
    const real = files.physical(cwd);
    for (const start of typeof real === 'string' && real !== cwd ? [cwd, real] : [cwd]) {
      for (let dir = start, first = true; ; first = false) {
        const dotGit = `${dir === '/' ? '' : dir}/.git`;
        const pointer = files.readFile(dotGit);
        const named = typeof pointer === 'string' && pointer.startsWith('gitdir: ') ? pointed(dir, pointer.slice('gitdir: '.length)) : [];
        let settled = false;
        for (const gitDir of named) settled = take(gitDir) || settled;
        if (named.length === 0 && (first || files.readFile(`${dotGit}/HEAD`) !== null)) settled = take(dotGit);
        // A bare repository: the directory itself.
        const head = settled ? null : files.readFile(`${dir === '/' ? '' : dir}/HEAD`);
        if (head === undefined || (typeof head === 'string' && gitHead.test(head))) settled = take(dir);
        if (settled || dir === '/') break;
        dir = dir.slice(0, dir.lastIndexOf('/')) || '/';
      }
    }
    return [...dirs];
  }

  /** A place the code may stop at with an expansion error (see `aborts`). */
  mayAbort(state: State): void {
    this.aborts?.push(clone(state));
  }

  /** Whether `path` is a symlink to what holds secrets, by the filesystem. */
  leadsToSecret(path: string): boolean {
    const real = this.files!.realpath(path);
    // Where it leads isn't known, by a filesystem that could say: it may lead to one.
    if (real === undefined) return this.files!.links;
    return typeof real === 'string' && real !== path && (secretFile(real, false) || secretDirectory(real));
  }

  /**
   * The paths an absolute glob matches, by the listings, its wildcards matching a leading dot when `dots`; `undefined`
   * where a listing isn't known, or there are more than the analysis looks at.
   */
  globMatches(pattern: string, dots = true): string[] | undefined {
    const files = this.files!;
    if (!files.lists) return undefined;
    let paths = [''];
    for (const part of pattern.split('/').filter(Boolean)) {
      if (!/[*?[\\]/.test(part)) {
        paths = paths.map((path) => `${path}/${part}`);
        continue;
      }
      const matcher = globRegExp(part);
      const next: string[] = [];
      for (const path of paths) {
        const names = files.readDirectory(path || '/');
        if (names === undefined) return undefined;
        for (const name of names ?? []) {
          if (!dots && name.startsWith('.') && !part.startsWith('.')) continue;
          if (matcher.test(name)) next.push(`${path}/${name}`);
        }
      }
      if (next.length > 1000) return undefined;
      paths = next;
    }
    return paths;
  }

  /** Whether a glob, as its parts, may match something under `tree`. */
  under(parts: readonly string[], tree: string): boolean {
    const depth = tree.split('/').filter(Boolean).length;
    return depth < parts.length && globFits(parts.slice(0, depth), tree);
  }

  /**
   * A copy or a move of a directory that holds secrets by its listing, or of one that isn't known, or of what an
   * earlier one made: what it writes holds them too (`secretTrees`).
   */
  carriesSecrets(program: string | null, parsed: Parsed, writes: Arg[], ctx: Context, call: Call): void {
    const files = this.files;
    const cwd = call.cwd;
    if (!files?.lists || writes.length === 0) return;
    // What an archive holds isn't known, nor then what a pattern matches where it's extracted.
    if (writes.includes(extraction)) {
      const into = parsed.cwd?.kind === 'static' && cwd?.startsWith('/') ? this.openedPath(cwd, parsed.cwd.value, call.home) : undefined;
      const unplaced = parsed.cwd === undefined ? !cwd?.startsWith('/') : into === undefined;
      // With -P a member's name may be absolute, and with an option the spec doesn't know, anything.
      const old = parsed.positionals[0]?.kind === 'static' && /^[a-zA-Z]*P/.test(parsed.positionals[0].value);
      const absolute = parsed.options['-P'] !== undefined || parsed.options['--absolute-names'] !== undefined;
      const wide = old || absolute || parsed.unknownOptions.length > 0;
      this.secretTrees.add(unplaced || wide ? '/' : (into ?? cwd!));
      return;
    }
    if (!cwd?.startsWith('/') || !/^(cp|mv|rsync|install|ln)$/.test(program ?? '')) return;
    const place = (arg: Arg) => (arg.kind === 'static' ? resolvePath(cwd, arg.value, call.home)?.replace(/(?<=.)\/+$/, '') : undefined);
    const carried = parsed.positionals.some((arg) => {
      const path = place(arg);
      if (path === undefined) return false;
      if ([...this.secretTrees].some((tree) => path === tree || path.startsWith(`${tree}/`))) return true;
      const names = files.readDirectory(path);
      if (names === null) return false;
      return names === undefined || this.listingHolds(path, true, [], this.gitConfigFamily(cwd, call), ctx, call);
    });
    if (!carried) return;
    for (const arg of writes) {
      const path = place(arg);
      if (path !== undefined) this.secretTrees.add(path);
    }
  }

  /**
   * Whether the directory `root` holds a file that holds secrets, by its listing, past `node_modules`: what a program
   * reading it whole prints. A git config with a credential counts, and so does a symlink into what holds secrets.
   * `hidden`: whether the program reads hidden files; `include`: the globs it limits files to, when it does. A listing
   * that isn't known (a finding), or is deeper or wider than the analysis looks, may hold one. Without listings, none
   * is looked for.
   */
  listingHolds(root: string, hidden: boolean, include: string[], family: Set<string>, ctx: Context, call: Call, ignores = false): boolean {
    const files = this.files!;
    if (!files.lists) return false;
    const matcher = include.length > 0 ? ignore().add(include) : undefined;
    const queue: [string, number][] = [[root, 0]];
    for (let next = 0; next < queue.length; next++) {
      if (next >= 20_000) return true;
      const [dir, depth] = queue[next]!;
      const names = files.readDirectory(dir);
      if (names === undefined) {
        this.finding(ctx, 'unknown-file', `What \`${dir}\` holds isn't known`, call.span);
        return true;
      }
      if (names === null) continue;
      if (depth >= 16 && names.length > 0) return true;
      if (ignores && !hidden && this.dirWhitelists(dir, names, ctx)) return this.listingHolds(root, true, include, family, ctx, call);
      for (const name of names) {
        if (!hidden && name.startsWith('.')) continue;
        if (name.toLowerCase() === 'node_modules') continue;
        const child = `${dir === '/' ? '' : dir}/${name}`;
        // What git keeps compressed holds no text a search matches.
        if (name === 'objects' && /(^|\/)\.git(\/modules\/.+)?$/i.test(dir)) continue;
        const relative = child.slice(root === '/' ? 1 : root.length + 1);
        if (matcher && !matcher.ignores(relative) && files.readDirectory(child) === null) continue;
        if (secretFile(child, false)) return true;
        if ((gitConfigFile.test(child) || family.has(child)) && this.gitConfigHolds(child, true, ctx, call)) return true;
        if (this.leadsToSecret(child)) return true;
        queue.push([child, depth + 1]);
      }
    }
    return false;
  }

  /**
   * Whether an ignore file rg reads above `root` may let hidden files in with a `!` line (`!.env`): one in a directory
   * above it, or git's global excludes. Those in `root` and below are `listingHolds`'s.
   */
  mayWhitelist(root: string, family: Set<string>, ctx: Context, call: Call): boolean {
    const files = this.files!;
    if (!files.lists) return false;
    for (let dir = root; dir !== '/';) {
      dir = dir.slice(0, dir.lastIndexOf('/')) || '/';
      const names = files.readDirectory(dir);
      if (names === undefined || (names !== null && this.dirWhitelists(dir, names, ctx))) return true;
    }
    const excludes = configHome(call)?.startsWith('/') ? [`${configHome(call)}/git/ignore`] : [];
    for (const config of family) {
      const text = files.readFile(config);
      if (typeof text !== 'string') continue;
      for (const entry of parseGitConfig(text).entries) {
        if (entry.key !== 'core.excludesfile') continue;
        const path = this.openedPath(config.slice(0, config.lastIndexOf('/')) || '/', entry.value, call.home);
        if (path === undefined || /[$`]/.test(entry.value)) return true;
        excludes.push(path);
      }
    }
    return excludes.some((path) => this.whitelists(path, ctx));
  }

  /** Whether an ignore file rg reads in `dir` (which holds `names`) may let hidden files in. */
  dirWhitelists(dir: string, names: string[], ctx: Context): boolean {
    const at = (name: string) => `${dir === '/' ? '' : dir}/${name}`;
    const here = ['.ignore', '.rgignore', '.gitignore'].filter(
      (name) => names.includes(name) || this.changed(at(name), ctx, 'contents') === true,
    );
    if (names.includes('.git')) here.push('.git/info/exclude');
    if (here.some((name) => this.whitelists(at(name), ctx))) return true;
    // A worktree's `.git` is a file that names its git directory, whose `commondir` names where the excludes are.
    const pointer = names.includes('.git') ? this.files!.readFile(at('.git')) : null;
    if (pointer === null) return false;
    const gitDir = /^gitdir:[ \t]*(.+?)[ \t\r]*$/m.exec(pointer ?? '')?.[1];
    const led = gitDir === undefined ? undefined : this.openedPath(dir, gitDir);
    if (led === undefined) return true;
    const common = this.files!.readFile(`${led}/commondir`);
    if (common === undefined) return true;
    const shared = common === null ? led : this.openedPath(led, common.trim());
    return shared === undefined || this.whitelists(`${shared}/info/exclude`, ctx);
  }

  /** Whether an ignore file may let in what it would skip: a `!` line, contents not known, or ones the script may have written. */
  whitelists(path: string, ctx: Context): boolean {
    if (this.changed(path, ctx, 'contents') === true) return true;
    const text = this.files!.readFile(path);
    return text === undefined || (text !== null && /^[^\S\n]*!/m.test(text));
  }

  /**
   * What a recursive `cp` writes onto a copy that's already there: it opens each file it copies over, so a symlink
   * among them (`d/a -> ~/.bashrc`) leads the write wherever it points. Each symlink the listings show is a write of
   * its own; a tree the script may have changed, or whose listing isn't known or is deeper or wider than the analysis
   * looks, may hold any. Without listings, none is looked for.
   */
  copiedOnto(program: string | null, parsed: Parsed, call: Call, ctx: Context): Arg[] {
    const files = this.files;
    const cwd = call.cwd;
    if (program !== 'cp' || !files?.lists || !cwd?.startsWith('/')) return [];
    if (!parsed.options['--recursive'] && !parsed.options['--archive'] && parsed.unknownOptions.length === 0) return [];
    const directories = parsed.options['--target-directory'] ?? [];
    // The copies, not the directories they're made in: with -T the target is the copy.
    const roots = parsed.options['--no-target-directory']
      ? parsed.positionals.slice(-1)
      : parsed.writes.filter((write) => !parsed.positionals.includes(write) && !directories.includes(write));
    const found: Arg[] = [];
    for (const root of roots) {
      const path = root.kind === 'static' ? resolvePath(cwd, root.value, call.home) : undefined;
      if (root.kind !== 'static' || !path?.startsWith('/')) continue;
      const anything = dynamicArg(`${root.value}/…`, 'placeholder', false, `${root.value.replace(/\/+$/, '')}/`);
      if (this.reached(path, `${path}/.git`, ctx) === true) {
        found.push(anything);
        continue;
      }
      const queue: [string, number][] = [[path, 0]];
      for (let next = 0; next < queue.length; next++) {
        const [dir, depth] = queue[next]!;
        const names = next >= 20_000 ? undefined : files.readDirectory(dir);
        if (names === undefined || (depth >= 16 && names !== null && names.length > 0)) {
          found.push(anything);
          break;
        }
        for (const name of names ?? []) {
          const child = `${dir === '/' ? '' : dir}/${name}`;
          const real = files.realpath(child);
          if (real === undefined) found.push(anything);
          else if (real !== null && real !== child) found.push({ kind: 'static', value: child });
          else queue.push([child, depth + 1]);
        }
      }
    }
    return found;
  }

  /** Whether something is at `path`: `undefined` when that isn't known, or the script may have changed it (a finding). */
  exists(path: string, ctx: Context, call: Call): boolean | undefined {
    if (path.startsWith('~')) {
      this.finding(ctx, 'unknown-file', `Where \`${path}\` is isn't known`, call.span);
      return undefined;
    }
    const real = this.files!.realpath(path);
    const changed = this.changed(path, ctx, 'contents');
    if (changed !== false) this.changedFinding(path, changed, ctx, call, true);
    if (changed === true) return undefined;
    if (real === undefined) this.finding(ctx, 'unknown-file', `Whether \`${path}\` is there isn't known`, call.span);
    return real === undefined ? undefined : real !== null;
  }

  /**
   * Git config, the work tree's writes and the hooks, of the repository git takes: the one `--git-dir` or `--bare`
   * names, else the first it finds from `cwd` up, in `.git` or in the directory itself. One that may not be a
   * repository (git wants a `HEAD`, `objects` and `refs`) is followed, and so are those above it. `false` when which
   * it takes isn't settled, so what it runs may not all have been followed.
   */
  gitProject(cwd: string | undefined, parsed: Parsed, state: State, ctx: Context, call: Call): boolean {
    if (!this.files || !cwd) return false;
    // What isn't known is read as absent, so that one round of fetching asks for everything up to the root.
    const texts = new Map<string, string | undefined>();
    const readFile = (path: string) => {
      if (!texts.has(path)) texts.set(path, this.read(path, ctx, call));
      return texts.get(path);
    };
    const staticPath = (arg: Arg | true | undefined) =>
      arg !== undefined && arg !== true && arg.kind === 'static' ? this.openedPath(cwd, arg.value, call.home) : undefined;
    const tree = parsed.options['--work-tree']?.at(-1);
    const workTree = staticPath(tree);
    const writesTree = gitWritesTree.test(parsed.subcommands.join(' '));
    const hooks = gitHooksOf(parsed);
    /** Where a worktree's git directory keeps what it shares with the others: its config and hooks. */
    const commonOf = (gitDir: string): string => {
      const pointer = readFile(`${gitDir}/commondir`)?.replace(/[\r\n]+$/, '');
      return pointer ? this.pointedTo(gitDir, pointer, ctx, call) : gitDir;
    };
    /** A directory for certain: something is there, and it isn't a file. */
    const directory = (path: string): boolean => this.exists(path, ctx, call) === true && this.files!.readFile(path) === null;
    /** Whether git takes `gitDir` for certain: a `HEAD` it can read, with the directories `objects` and `refs` beside it. */
    const valid = (gitDir: string): boolean => {
      const head = readFile(`${gitDir}/HEAD`);
      if (head === undefined || !/^(ref:\s*refs\/|[0-9a-f]{40})/.test(head)) return false;
      // A symlinked HEAD git takes only when its text starts `refs/`, which a filesystem's answers don't show.
      const realDir = this.files!.realpath(gitDir);
      const realHead = this.files!.physical(`${gitDir}/HEAD`);
      if (realDir === undefined || realHead !== `${(realDir ?? gitDir) === '/' ? '' : (realDir ?? gitDir)}/HEAD`) return false;
      const common = commonOf(gitDir);
      return directory(`${common}/objects`) && directory(`${common}/refs`);
    };
    /** Whether `gitDir` has a `HEAD`: without one, git never takes it. Not knowing is a finding. */
    const heads = new Map<string, boolean>();
    const hasHead = (gitDir: string): boolean => {
      if (!heads.has(gitDir)) heads.set(gitDir, this.exists(`${gitDir}/HEAD`, ctx, call) === true);
      return heads.get(gitDir)!;
    };

    const followed = new Set<string>();
    const walked = new Set<string>();
    /**
     * Follows the repository in `gitDir` whose work tree is `root`: `inside` is what git doesn't rewrite there, and
     * `hooksFrom` where it runs the hooks, when that's certain.
     */
    const follow = (gitDir: string, root: string, inside: string, hooksFrom?: string): void => {
      if (followed.has(gitDir)) return;
      followed.add(gitDir);
      const common = commonOf(gitDir);
      const entries: { key: string; value: string; conditional: boolean }[] = [];
      const visited = new Set<string>();
      const load = (path: string, depth: number, conditional: boolean): void => {
        if (visited.has(path)) return;
        if (depth > 16) {
          this.finding(ctx, 'exec-config', 'Git config includes exceed the analysis limit', call.span);
          return;
        }
        visited.add(path);
        const text = readFile(path);
        if (text === undefined) return;
        const parsed = parseGitConfig(text);
        if (parsed.bad) this.finding(ctx, 'exec-config', `Git config ${path} isn't read here as git reads it`, call.span);
        for (const entry of parsed.entries) {
          if (entry.key === 'include.path' || (entry.key.startsWith('includeif.') && entry.key.endsWith('.path'))) {
            if (/[${}]/.test(entry.value)) {
              this.finding(ctx, 'exec-config', `Git config include path is dynamic: ${entry.value}`, call.span);
              continue;
            }
            const base = path.slice(0, Math.max(0, path.lastIndexOf('/'))) || '.';
            const included = this.openedPath(base, entry.value, call.home);
            if (included === undefined && entry.value.split('/').includes('..')) {
              this.finding(ctx, 'exec-config', `Where git config include path ${entry.value} leads isn't known`, call.span);
              continue;
            }
            load(included ?? `${base}/${entry.value}`, depth + 1, conditional || entry.key !== 'include.path');
          } else {
            entries.push({ ...entry, conditional });
          }
        }
      };
      load(`${common}/config`, 0, false);
      // What `extensions.worktreeConfig` makes git read as well.
      load(`${gitDir}/config.worktree`, 0, true);
      if (entries.some((entry) => gitCredential(entry.key, entry.value))) this.gitCredentials = true;
      // A key that names a file git reads, and prints a line of when it isn't what git wants (`blame.ignoreRevsFile`,
      // `fetch.fsck.skipList`) or takes whole as a commit's message (`commit.template`).
      for (const entry of entries) {
        if (!gitFileKeys.test(entry.key.toLowerCase())) continue;
        // As written, from the work tree, and where a link in it leads.
        const named = resolvePath(root, entry.value, call.home);
        const led = named?.startsWith('/') ? this.files!.physical(named) : undefined;
        if (
          [entry.value, named, led].some((path) => path !== undefined && secretFile(path, false)) ||
          (named?.startsWith('/') && led === undefined)
        )
          this.finding(ctx, 'exec-config', `git config \`${entry.key}\` names a file that holds secrets, which git reads`, call.span);
      }
      // And its own files, which it prints from the same way: one that is a link out of the repository is another file.
      for (const dir of new Set([gitDir, common])) {
        const real = this.files!.realpath(dir);
        for (const name of gitStateFiles) {
          const led = this.files!.realpath(`${dir === '/' ? '' : dir}/${name}`);
          // A filesystem that can't say where links lead shows none, here as elsewhere; one that can and doesn't
          // know of this file may be hiding one.
          if (led === null || !this.files!.links) continue;
          if (led === undefined || typeof real !== 'string') {
            this.finding(ctx, 'unknown-file', `Where \`${dir}/${name}\` leads isn't known`, call.span);
            continue;
          }
          if (led === `${real === '/' ? '' : real}/${name}`) continue;
          this.finding(ctx, 'unknown-file', `\`${dir}/${name}\` is a link to another file, which git reads and prints from`, call.span);
        }
      }
      // A remote may still be named by the old files git reads beside its config.
      if (gitPrintsConfig(parsed) && this.files!.lists) {
        for (const dir of ['remotes', 'branches']) {
          for (const name of this.files!.readDirectory(`${common}/${dir}`) ?? [])
            if (this.gitConfigHolds(`${common}/${dir}/${name}`, false, ctx, call)) this.gitCredentials = true;
        }
      }
      if (call.recorded) for (const name of remoteConfigOptions(entries, parsed)) (call.recorded.options[name] ??= []).push(true);
      // The repository's `tag.gpgSign` makes a tag with no message open the editor.
      const signed = entries.some((entry) => signsTags(`${entry.key}=${entry.value}`));
      if (
        call.recorded &&
        signed &&
        parsed.subcommands[0] === 'tag' &&
        tagWithoutMessage(parsed) &&
        !call.recorded.effects.includes('exec:arbitrary')
      )
        call.recorded.effects.push('exec:arbitrary');
      const hooksPaths = entries.filter((entry) => entry.key.toLowerCase() === 'core.hookspath');
      for (const entry of entries) {
        if (hooksPaths.includes(entry) || !gitConfig(entry.key, entry.value)) continue;
        this.gitConfigEntry({ kind: 'static', value: `${entry.key}=${entry.value}` }, state, ctx, call);
      }
      // The hooks of `core.hooksPath` are followed like those in `.git/hooks`, where that directory is certain: git
      // reads `~` and `%(prefix)` in it, and a relative one from where it runs the hook.
      const hooksPath = hooksPaths.at(-1)?.value;
      // A repository whose config says it's bare runs a relative hooks path from wherever git started.
      const bare = entries.some((entry) => entry.key === 'core.bare' && !/^(false|no|off|0)$/i.test(entry.value));
      const certain = (path: string): string | undefined => {
        // `:(optional)` before a path makes git drop the setting when nothing is there.
        if (path === '' || path.startsWith('%(') || path.startsWith(':(') || hooksPaths.some((entry) => entry.conditional))
          return undefined;
        if (path.startsWith('/')) return this.openedPath(root, path);
        if (path.startsWith('~'))
          return /^~(\/|$)/.test(path) && call.home !== undefined ? this.openedPath(root, path, call.home) : undefined;
        return hooksFrom === undefined || bare ? undefined : this.openedPath(hooksFrom, path);
      };
      let directory = `${common}/hooks`;
      if (hooksPath !== undefined) {
        const known = certain(hooksPath);
        if (known === undefined) this.gitConfigEntry({ kind: 'static', value: `core.hooksPath=${hooksPath}` }, state, ctx, call);
        directory = known ?? resolvePath(root, hooksPath) ?? hooksPath;
      }

      if (writesTree && tree !== undefined && workTree === undefined) this.wroteAnything();
      else if (writesTree) this.wroteTree(workTree ?? root, inside);
      for (const name of hooks) {
        // Unless an option the spec doesn't know may have taken `--no-verify` as its value.
        const skips = flag(parsed, '--no-verify') && !parsed.options['--verify'] && !mayTake(parsed);
        if (skips && ['pre-commit', 'commit-msg', 'pre-push'].includes(name)) continue;
        const path = `${directory}/${name}`;
        if (walked.has(path)) continue;
        walked.add(path);
        const script = readFile(path);
        // husky's dispatcher finds the project's hook from `$0` as text, so a hooks path ending in `.` or `..` points
        // it somewhere other than the folded path.
        if (script !== undefined && huskyStub(script) && hooksPath !== undefined && /(^|\/)\.\.?\/*$/.test(hooksPath)) {
          this.finding(ctx, 'loads-code', `git hook ${name} runs a husky hook the analysis doesn't place`, call.span);
          if (call.recorded) call.recorded.unplaced = true;
          continue;
        }
        // husky's stub runs the project's hook in `.husky`, which is what's walked.
        const hook = script === undefined ? undefined : huskyHook(path, script, readFile);
        if (!hook) continue;
        // Git runs it with what its first line names, and with `sh` when there's none; husky's with `sh`.
        const shell = hook.husky ? 'sh' : interpreter(hook.text);
        if (shell === undefined) {
          this.finding(ctx, 'loads-code', `git hook ${name} runs with a program the analysis doesn't read`, call.span);
          if (call.recorded) call.recorded.unplaced = true;
          continue;
        }
        if (shell === 'sh') this.dashSyntax(hook.text, ctx, call, `git hook ${name}`);
        this.code(hook.text, shellState(state, workTree ?? root, shell), ctx, call, `git hook ${name}`);
      }
      // A hook may write another, or what husky's stubs source, which git runs after it (`reference-transaction` after
      // `pre-commit`, a second stub): each is read again once they've all run, past what was read before.
      for (const path of walked) {
        const again = this.read(path, ctx, call);
        if (again !== undefined) huskyHook(path, again, (file) => this.read(file, ctx, call));
      }
    };

    /** The submodules `.gitmodules` names in the work tree at `root`: commands that look into them run their config. */
    const nested = new Set<string>();
    const submodules = (root: string): void => {
      if (nested.has(root)) return;
      nested.add(root);
      if (nested.size > 64) {
        this.finding(ctx, 'exec-config', 'Submodules nest deeper than the analysis follows', call.span);
        return;
      }
      // What was there, since git's own writes to the work tree may rewrite it but make no repository.
      const path = `${root}/.gitmodules`;
      const text = this.files!.readFile(path);
      if (text === undefined) this.finding(ctx, 'unknown-file', `What \`${path}\` holds isn't known`, call.span);
      if (text === undefined || text === null) return;
      const parsed = parseGitConfig(text);
      if (parsed.bad) this.finding(ctx, 'exec-config', `${root}/.gitmodules isn't read here as git reads it`, call.span);
      for (const entry of parsed.entries) {
        if (!/^submodule\..*\.path$/.test(entry.key)) continue;
        const sub = this.openedPath(root, entry.value);
        if (sub === undefined || !sub.startsWith('/')) {
          this.finding(ctx, 'exec-config', `Where submodule ${entry.value} is isn't known`, call.span);
          continue;
        }
        // A submodule's own submodules are looked into as well.
        if (followNested(sub) !== undefined) submodules(sub);
      }
    };

    /** A repository in the work tree at `sub` (a submodule, or a gitlink), followed: its git directory, if there is one. */
    const followNested = (sub: string, name = '.git'): string | undefined => {
      const dotGit = `${sub}/${name}`;
      const pointer = gitfile(readFile(dotGit));
      if (pointer !== undefined) {
        const gitDir = this.pointedTo(sub, pointer, ctx, call);
        follow(gitDir, sub, dotGit, sub);
        modules(gitDir, sub);
        return gitDir;
      }
      if (readFile(`${dotGit}/config`) === undefined && !hasHead(dotGit)) return undefined;
      follow(dotGit, sub, dotGit, sub);
      modules(dotGit, sub);
      return dotGit;
    };

    /** Git looks into nested repositories the analysis couldn't look for: what they run is the invocation's mark. */
    const unlooked = (): void => {
      if (call.recorded && !call.recorded.effects.includes('exec:nested')) call.recorded.effects.push('exec:nested');
    };

    /** How long the object names of the repository in `gitDir` are: its config's `extensions.objectFormat`. */
    const hashSize = (gitDir: string): 20 | 32 | undefined => {
      const text = readFile(`${commonOf(gitDir)}/config`);
      if (text === undefined) return undefined;
      const format = parseGitConfig(text)
        .entries.filter((entry) => entry.key.toLowerCase() === 'extensions.objectformat')
        .at(-1)
        ?.value.toLowerCase();
      return format === undefined || format === 'sha1' ? 20 : format === 'sha256' ? 32 : undefined;
    };

    /**
     * The gitlinks the index of `gitDir` records, with whether git may have added repositories since (`added`), which
     * it found where no `.gitignore` ignores them: `undefined` when it can't be read here, and `null` when what it
     * holds isn't known yet (a finding).
     */
    const indexed = (gitDir: string): { links: string[]; added: boolean } | null | undefined => {
      const files = this.files!;
      if (!files.readsBytes || state.vars.has('GIT_INDEX_FILE') || state.exported.has('GIT_INDEX_FILE')) return undefined;
      const path = `${gitDir}/index`;
      // An index git may have rewritten (`git update-index`, `git stash pop`) may hold any repository in the tree, and
      // so may one anything else wrote.
      const writes = this.indexWrites(ctx);
      if (writes === 'any' || this.changed(path, ctx, 'contents') !== false) return undefined;
      const bytes = files.readBytes(path);
      if (bytes === undefined) {
        this.finding(ctx, 'unknown-file', `What \`${path}\` holds isn't known`, call.span);
        return null;
      }
      const added = writes === 'adds';
      if (bytes === null) return { links: [], added };
      const size = hashSize(gitDir);
      const links = size === undefined ? undefined : gitlinks(bytes, size);
      return links === undefined ? undefined : { links, added };
    };

    /**
     * Repositories nested in the work tree at `root` that git looks into, `.gitmodules` or not: the gitlinks the index
     * of `gitDir` records. A command that checks out another commit looks into those of that commit, at any path, so
     * then (and when the index can't be read) every repository in the tree is, found by listing it without following
     * symlinks, as git doesn't. After a plain `git add`, which records none a `.gitignore` ignores, the listing skips
     * what the `.gitignore` files ignore. What can't be looked for is `exec:nested`.
     */
    const listed = new Set<string>();
    const nestedRepositories = (root: string, gitDir: string): void => {
      if (listed.has(root)) return;
      listed.add(root);
      const index = writesTree ? undefined : indexed(gitDir);
      if (index === null) return;
      if (index !== undefined) {
        for (const link of index.links) {
          const sub = `${root === '/' ? '' : root}/${link}`;
          const subGit = followNested(sub);
          if (subGit !== undefined) nestedRepositories(sub, subGit);
        }
        if (!index.added) return;
      }
      const files = this.files!;
      if (!files.lists) return unlooked();
      const ignoring = index !== undefined;
      // Each listed directory's own `.gitignore`: `null` for none, `undefined` for one that can't be read as git does.
      const rules = new Map<string, Ignore | null | undefined>();
      const parents = new Map<string, string>();
      const rulesOf = (dir: string, real: string | undefined, names: string[]): Ignore | null | undefined => {
        if (!names.includes('.gitignore')) return null;
        const path = `${dir === '/' ? '' : dir}/.gitignore`;
        // Git reads no `.gitignore` through a symlink.
        if (real === undefined || files.realpath(path) !== `${real === '/' ? '' : real}/.gitignore`) return undefined;
        if (this.changed(path, ctx, 'contents') !== false) return undefined;
        const text = files.readFile(path);
        return typeof text === 'string' ? ignore().add(text) : undefined;
      };
      /**
       * Whether the `.gitignore` files from `dir` up to the root ignore its subdirectory `child`: the deepest whose
       * patterns match decides.
       */
      const ignored = (dir: string, child: string): boolean => {
        for (let at: string | undefined = dir; at !== undefined; at = parents.get(at)) {
          const own = rules.get(at);
          if (own === null) continue;
          if (own === undefined) return false;
          const { ignored, unignored } = own.test(`${child.slice(at === '/' ? 1 : at.length + 1)}/`);
          if (ignored || unignored) return ignored;
        }
        return false;
      };
      const queue: [string, string | undefined][] = [[root, files.physical(root)]];
      // A repository the script may have put in the tree before now (`cp -r`) isn't in its listing.
      const changed = this.reached(root, `${root === '/' ? '' : root}/.git`, ctx);
      if (changed !== false) this.changedFinding(root, changed, ctx, call, true);
      for (let next = 0; next < queue.length; next++) {
        if (next >= 50_000) return unlooked();
        const [dir, real] = queue[next]!;
        const names = files.readDirectory(dir);
        if (names === undefined) {
          this.finding(ctx, 'unknown-file', `What \`${dir}\` holds isn't known`, call.span);
          continue;
        }
        if (names === null) continue;
        if (ignoring) rules.set(dir, rulesOf(dir, real, names));
        for (const name of names) {
          const child = `${dir === '/' ? '' : dir}/${name}`;
          // A filesystem that folds case finds `.GIT` where git looks for `.git`.
          if (name.toLowerCase() === '.git') {
            if (dir !== root) followNested(dir, name);
            continue;
          }
          if (ignoring && ignored(dir, child)) continue;
          parents.set(child, dir);
          // A symlink to a directory is no directory git descends into.
          const childReal = files.realpath(child);
          if (childReal === undefined || real === undefined) {
            queue.push([child, undefined]);
            continue;
          }
          if (childReal !== null && childReal === `${real === '/' ? '' : real}/${name}`) queue.push([child, childReal]);
        }
      }
    };

    /** What it may record in the index of `gitDir` (`git add` a nested repository) is read again by a later command. */
    const wroteIndex = (): void => {
      const subcommand = parsed.subcommands[0] ?? '';
      if (gitKeepsIndex.test(subcommand)) return;
      const plain =
        gitAddsOnly.test(subcommand) &&
        !parsed.maybeOptions &&
        parsed.unknownOptions.length === 0 &&
        !(subcommand !== 'rm' && (parsed.options['--force'] || parsed.options['-f']));
      const before = this.written.index;
      for (const written of this.recorded) written.index = widerIndex(written.index, plain ? 'adds' : 'any');
      // Code walked before it (a loop's first pass) is walked again.
      if (this.written.index !== before) this.writes++;
    };

    /**
     * The git directories of submodules kept in the repository's own, under `modules`, followed whether a work tree
     * holds them or not: git fetches into those it doesn't (`fetch`'s on-demand recursion), and checks them out again.
     * A submodule's name may hold slashes, so a directory there that isn't a git directory is listed too.
     */
    const kept = new Set<string>();
    const modules = (gitDir: string, root: string): void => {
      const top = `${commonOf(gitDir)}/modules`;
      if (kept.has(top)) return;
      kept.add(top);
      if (this.exists(top, ctx, call) === false) return;
      const files = this.files!;
      if (!files.lists) return unlooked();
      const pending = [top];
      for (let next = 0; next < pending.length; next++) {
        if (next >= 1000) return unlooked();
        const dir = pending[next]!;
        const names = files.readDirectory(dir);
        if (names === undefined) {
          this.finding(ctx, 'unknown-file', `What \`${dir}\` holds isn't known`, call.span);
          continue;
        }
        if (names === null) continue;
        for (const name of names) {
          const child = `${dir}/${name}`;
          if (readFile(`${child}/config`) === undefined && !hasHead(child)) {
            pending.push(child);
            continue;
          }
          follow(child, root, child);
          const inner = `${commonOf(child)}/modules`;
          if (!kept.has(inner)) {
            kept.add(inner);
            pending.push(inner);
          }
        }
      }
    };

    // `--bare` makes the working directory the repository, unless `--git-dir` names one.
    const given = parsed.options['--git-dir']?.at(-1);
    const bare = parsed.options['--bare'] !== undefined;
    if (given !== undefined || bare) {
      const gitDir = given === undefined ? cwd : staticPath(given);
      if (gitDir === undefined) {
        this.finding(ctx, 'exec-config', 'The repository git reads is only known at run time', call.span);
        return false;
      }
      // Without `--bare`, the work tree is where git runs, unless `--work-tree` names one.
      const top = tree !== undefined ? workTree : bare ? undefined : cwd;
      if (tree !== undefined && workTree === undefined)
        this.finding(ctx, 'exec-config', 'The work tree git looks into is only known at run time', call.span);
      if (top !== undefined) {
        submodules(top);
        nestedRepositories(top, gitDir);
      }
      wroteIndex();
      follow(gitDir, top ?? cwd, gitDir);
      modules(gitDir, top ?? cwd);
      return true;
    }

    /** Git's discovery from `start` up: whether it settled on a repository, every one it may take followed. */
    const discover = (start: string): boolean => {
      let dir = start;
      for (let depth = 0; depth < 16; depth++) {
        const dotGit = resolvePath(dir, '.git');
        if (!dotGit) return false;
        // A `.git` file names the git directory, which git takes or fails on.
        const pointer = gitfile(readFile(dotGit));
        // Git runs the hooks of a repository it finds in a `.git` in the work tree, unless it's told of another.
        const hooksFrom = tree === undefined ? dir : undefined;
        // What it reads from the work tree, it reads before it writes there.
        // The gitlinks in the index are paths in the work tree `--work-tree` names, when it names one.
        if (tree !== undefined && workTree === undefined)
          this.finding(ctx, 'exec-config', 'The work tree git looks into is only known at run time', call.span);
        const top = workTree ?? dir;
        if (pointer !== undefined) {
          const gitDir = this.pointedTo(dir, pointer, ctx, call);
          submodules(top);
          nestedRepositories(top, gitDir);
          wroteIndex();
          follow(gitDir, dir, dotGit, hooksFrom);
          modules(gitDir, top);
          return true;
        }
        if (readFile(`${dotGit}/config`) !== undefined || hasHead(dotGit)) {
          submodules(top);
          nestedRepositories(top, dotGit);
          wroteIndex();
          follow(dotGit, dir, dotGit, hooksFrom);
          modules(dotGit, top);
          if (valid(dotGit)) return true;
        }
        // The directory itself, when it has what a `.git` has: a bare repository, or one made to look like it.
        if (hasHead(dir)) {
          follow(dir, dir, dir);
          modules(dir, workTree ?? dir);
          if (valid(dir)) return true;
        }
        const parent = resolvePath(dir, '..');
        // Up to the root, every directory git may have taken was followed.
        if (!parent || parent === dir) return followed.size > 0;
        dir = parent;
      }
      this.finding(ctx, 'exec-config', 'The repository git finds may be further up than the analysis looks', call.span);
      return false;
    };
    // Git looks up from where it really is (`getcwd`), past the symlinks the shell's path went through.
    const real = cwd.startsWith('/') ? this.files.physical(cwd) : cwd;
    if (real === undefined) this.finding(ctx, 'unknown-file', `Where \`${cwd}\` really is isn't known`, call.span);
    const settled = discover(cwd);
    return real === undefined || real === cwd ? settled : discover(real) && settled;
  }

  /**
   * A function exported to the environment: every Bash a later program starts defines it, project code's own and git's
   * hooks among them, which the analysis doesn't all see. As `BASH_FUNC_name%%=…` given to a program is.
   */
  exportedFunction(name: string, ctx: Context, span: [number, number]): void {
    this.finding(ctx, 'sensitive-variable', `The function ${name} is exported: a Bash any later program starts runs it in its place`, span);
  }

  /** The git directory a `.git` file or `commondir` names, from `base`, as the kernel finds it. */
  pointedTo(base: string, pointer: string, ctx: Context, call: Call): string {
    const path = this.openedPath(base, pointer);
    if (path !== undefined) return path;
    this.finding(ctx, 'exec-config', `Where the git directory ${pointer} leads isn't known`, call.span);
    return resolvePath(base, pointer) ?? pointer;
  }

  /**
   * The package.json scripts npm, pnpm or bun runs, each with its `pre` and `post` scripts, read before the invocation
   * is recorded: once the file shows a name is a script, the command from PATH pnpm and `bun run` would run in its
   * place is dropped, and a name bun finds no script for is a file it runs. `followed` is `false` when what runs may
   * not all be in `run`: no filesystem, a workspace's scripts, or a name only known at run time.
   */
  packageScripts(
    program: string,
    cwd: string | undefined,
    parsed: Parsed,
    ctx: Context,
    call: Call,
  ): { run: [string, string][]; followed: boolean } | undefined {
    const unfollowed = { run: [], followed: false };
    const verb = parsed.subcommands[0];
    // A word npm doesn't know is the start of one of its commands' names, never a script's.
    const given = !verb ? (program === 'npm' ? undefined : parsed.unknownSubcommand) : verb === 'run' ? parsed.positionals[0] : undefined;
    // Without a restart script, `npm restart` runs stop and start: each of them may.
    const names =
      given?.kind === 'static'
        ? [given.value]
        : verb === 'restart'
          ? ['restart', 'stop', 'start']
          : verb === 'test' || verb === 'start' || verb === 'stop' || (program === 'bun' && (verb === 'check' || verb === 'fmt'))
            ? [verb]
            : [];
    const lifecycle = program === 'bun' || !verb ? undefined : lifecycleScripts[verb];
    if (lifecycle) return this.lifecycle(program, lifecycle, cwd, parsed, ctx, call);
    // pnpm installs before it runs when the dependencies aren't (`verify-deps-before-run`): it fetches them, writes
    // `node_modules` and the lockfile, and runs the project's install scripts.
    const verifies = program === 'pnpm' && (verb === undefined ? given !== undefined : /^(run|test|start|restart|stop|exec)$/.test(verb));
    const installs = verifies && this.files !== undefined && cwd !== undefined && this.pnpmInstalls(cwd, ctx, call);
    if (installs) parsed.effects.add('network').add('fs:write');
    // bunfig's `preload` (and `[test]`'s `root`) leading out of the project is another's code bun loads first.
    if (program === 'bun' && this.files && cwd && verb !== 'install' && this.bunfigLoadsOutside(cwd, verb === 'test', ctx, call))
      parsed.effects.add('exec:file');
    if (names.length === 0 || (program === 'bun' && verb === 'test')) return unfollowed;
    // bun runs a path (`./x`, `../x`, `/x`) as a file before a script of that name, and `-` as code from its input.
    if (program === 'bun' && given?.kind === 'static' && /^(\.{0,2}\/|-$)/.test(given.value)) {
      parsed.effects.add(given.value === '-' ? 'exec:arbitrary' : 'exec:file');
      if (given.value !== '-') parsed.reads.push(given);
      return unfollowed;
    }
    // The words after the name are appended to the script, quoted: they're not the project's, and change what it runs
    // (`npm test -- --config /tmp/x.ts`). Where the script isn't walked with them, they may make it run anything.
    const words = given ? parsed.positionals.slice(1) : parsed.positionals;
    // bun drops a `--` right after the name; npm's own parsing ends at it, and pnpm passes it on.
    const first = words[0];
    const extra = program === 'bun' && first?.kind === 'static' && first.value === '--' ? words.slice(1) : words;
    // npm has scripts of its own a project without them runs: `env` prints the environment.
    const builtinEnv = program === 'npm' && given?.kind === 'static' && given.value === 'env';
    const unwalked = () => {
      if (extra.length > 0) parsed.effects.add('exec:arbitrary');
      if (builtinEnv) parsed.effects.add('secrets:read').add('secrets:print');
      return unfollowed;
    };
    const shell = parsed.options['--shell']?.[0];
    // bun's own shell isn't sh: a script it runs there isn't walked, and may do anything.
    if (program === 'bun' && shell !== undefined && (shell === true || shell.kind !== 'static' || shell.value !== 'system')) {
      parsed.effects.add('exec:arbitrary');
      return unwalked();
    }
    if (!this.files || !cwd || workspaces[program]!.some((option) => parsed.options[option])) return unwalked();
    if (program === 'bun' && shell === undefined && !this.bunSystemShell(cwd, ctx, call)) {
      parsed.effects.add('exec:arbitrary');
      return unwalked();
    }
    const scripts = this.manifestScripts(cwd, ctx, call);
    if (!scripts) return unwalked();
    if (!this.scriptShell(program, cwd, parsed, ctx, call)) return unfollowed;
    if (extra.some((arg) => arg.kind !== 'static')) return unwalked();
    const appended = extra.map((arg) => ` '${(arg as Extract<Arg, { kind: 'static' }>).value.replaceAll("'", "'\\''")}'`).join('');
    // `bun run --parallel|--sequential` runs each name or glob as a script of its own, and pnpm every script a
    // `/regex/` name matches.
    const chosen = chosenScripts(program, parsed, given, scripts, extra.length > 0);
    if (chosen === null) {
      parsed.effects.add('exec:arbitrary');
      return unfollowed;
    }
    if (chosen !== undefined) {
      parsed.nested = [];
      const each = chosen.flatMap((one) => [`pre${one}`, one, `post${one}`]);
      return {
        run: each.flatMap((one): [string, string][] => (typeof scripts[one] === 'string' ? [[one, scripts[one]]] : [])),
        followed: true,
      };
    }
    const [name] = names;
    if (given && scripts[name!] === undefined) {
      // npm's own `env` and `restart`, for a project that doesn't define them.
      if (program === 'npm' && name === 'env') return { run: [['env', `env${appended}`]], followed: true };
      if (program === 'npm' && name === 'restart') return { run: [['restart', 'npm stop --if-present && npm start']], followed: true };
      if (program !== 'bun') return { run: [], followed: true };
      // bun runs a file of that name, `f` being `f.ts` too, and `bun run` a command from PATH after that.
      parsed.effects.add('exec:file');
      parsed.reads.push(given);
      return unfollowed;
    }
    if (given) parsed.nested = [];
    const run: [string, string][] = [];
    const before = installs ? ['pnpm:devPreinstall', 'preinstall', 'install', 'postinstall', 'preprepare', 'prepare', 'postprepare'] : [];
    for (const scriptName of before) {
      const script = scripts[scriptName];
      if (typeof script === 'string') run.push([scriptName, script]);
      else if (script !== undefined) this.finding(ctx, 'exec-config', `${program} script ${scriptName} is not a string`, call.span);
    }
    for (const scriptName of names.flatMap((each) => [`pre${each}`, each, `post${each}`])) {
      const script = scripts[scriptName];
      // Without a start script, npm before 12 and pnpm run `node server.js`.
      if (scriptName === 'start' && script === undefined && !given && program !== 'bun') run.push(['start', `node server.js${appended}`]);
      if (typeof script === 'string') run.push([scriptName, names.includes(scriptName) ? script + appended : script]);
      else if (script !== undefined) this.finding(ctx, 'exec-config', `${program} script ${scriptName} is not a string`, call.span);
    }
    return { run, followed: true };
  }

  /**
   * The scripts `npm pack` or `npm version` runs as it goes, and the git that `npm version` commits and tags with
   * before its last, whose hooks run too. `--ignore-scripts` skips the scripts only as a flag: npm reads
   * `--ignore-scripts=false` as the value it says.
   */
  lifecycle(
    program: string,
    names: string[],
    cwd: string | undefined,
    parsed: Parsed,
    ctx: Context,
    call: Call,
  ): { run: [string, string][]; followed: boolean } | undefined {
    const run: [string, string][] = [];
    const version = names.includes('version');
    // npm stages, commits and tags the new version (the hooks of a commit run), unless told not to.
    const git: [string, string] = ['(git)', 'git add -- package.json && git commit -m version && git tag -m version version'];
    if (!this.files || !cwd || workspaces[program]!.some((option) => parsed.options[option]))
      return { run: version ? [git] : [], followed: false };
    if (flag(parsed, '--ignore-scripts')) return { run: version ? [git] : [], followed: true };
    const scripts = this.manifestScripts(cwd, ctx, call);
    if (scripts && !this.scriptShell(program, cwd, parsed, ctx, call)) return { run: version ? [git] : [], followed: true };
    for (const name of names) {
      if (name === 'postversion') run.push(git);
      const script = scripts?.[name];
      if (typeof script === 'string') run.push([name, script]);
      else if (script !== undefined) this.finding(ctx, 'exec-config', `${program} script ${name} is not a string`, call.span);
    }
    return { run, followed: scripts !== undefined };
  }

  /**
   * Whether cargo, or the rustup proxy that runs it, takes configuration from above the project: a `.cargo/config.toml`
   * (whose `build.rustc-wrapper`, `target.*.runner` and aliases run programs), a `rust-toolchain` file (whose `path` is
   * the cargo that runs), or a workspace root's `Cargo.toml` (whose members, patches and target directory are the
   * build's), in any directory above where the script starts. Code from a place no one vouched for, as a project
   * elsewhere is. `$CARGO_HOME`'s own config, under HOME, is the user's. Only with files.
   */
  configuredAbove(cwd: string | undefined, ctx: Context, call: Call): boolean {
    const files = this.files;
    if (!files || cwd === undefined || !this.start.startsWith('/')) return false;
    // What project code may have put there is its own doing, as all it does is.
    const there = (path: string) => files.readFile(path) !== null || this.changed(path, ctx, 'contents') === true;
    // A manifest that names its workspace root (`package.workspace = "../x"`) takes it from there.
    const own = files.readFile(`${cwd === '/' ? '' : cwd}/Cargo.toml`);
    // However TOML spells the key: bare, quoted, or in an inline table (`package = { workspace = "../x" }`).
    // A quoted key may spell a letter as an escape (`"workspac\u0065"`): with one anywhere, the key may be there.
    const escaped = /\\[uUx]/;
    let found = typeof own === 'string' && (escaped.test(own) || /(^|[\s{,.])["']?workspace["']?\s*=\s*["']/m.test(own));
    // A manifest that's there and can't be read may name one.
    if (own === undefined) found = true;
    // Every one is asked for, so a filesystem that answers later learns of them all at once.
    // cargo looks up from where it really is: a start reached through a symlink has other directories above it.
    const real = files.physical(this.start);
    const starts = real === undefined || real === this.start ? [this.start] : [this.start, real];
    const above = starts.flatMap((start) => {
      const dirs: string[] = [];
      for (let dir = start; dir !== '/';) {
        dir = dir.slice(0, dir.lastIndexOf('/')) || '/';
        dirs.push(dir);
      }
      return dirs;
    });
    for (const dir of new Set(above)) {
      const base = dir === '/' ? '' : dir;
      const names = ['rust-toolchain', 'rust-toolchain.toml', ...(dir === call.home ? [] : ['.cargo/config.toml', '.cargo/config'])];
      for (const name of names) if (there(`${base}/${name}`)) found = true;
      const manifest = `${base}/Cargo.toml`;
      const text = files.readFile(manifest);
      // A workspace's table, however TOML spells it: `[workspace]`, `["workspace"]`, `workspace.members = …`, `workspace = {…}`.
      if (there(manifest) && (typeof text !== 'string' || escaped.test(text) || /^\s*\[?\s*["']?workspace["']?\s*[\].=]/m.test(text)))
        found = true;
    }
    return found;
  }

  /**
   * Whether npm or pnpm runs the project's own package scripts with `sh`, as they're walked: not when a `.npmrc` names
   * another `script-shell` (or pnpm's `pnpm-workspace.yaml` a `scriptShell`), or a `.npmrc` picks workspaces, which run
   * other packages' scripts. Both look for these in the directories above too, up to HOME, where a workspace root keeps
   * them. A program it names is `exec:file` (read, not walked); one only known at run time (`${VAR}`), or a
   * `scriptShell` the analysis doesn't read, is `exec:arbitrary`. bun keeps its own shell.
   */
  scriptShell(program: string, cwd: string, parsed: Parsed, ctx: Context, call: Call): boolean {
    if (program !== 'npm' && program !== 'pnpm') return true;
    const dirs: string[] = [];
    for (let dir = cwd; dir !== call.home;) {
      dirs.push(dir);
      const parent = dir.slice(0, dir.lastIndexOf('/')) || '/';
      if (parent === dir) break;
      dir = parent;
    }
    /** What's in the file at `path`: `undefined` when it isn't there. What the script wrote there, or what isn't known, `read` makes a finding of. */
    const text = (path: string): string | undefined =>
      this.files!.readFile(path) === null && this.changed(path, ctx, 'contents') === false ? undefined : this.read(path, ctx, call);
    const shell = (value: string, dir: string): boolean => {
      if (value === '' || value === 'sh' || value === '/bin/sh' || value === '/usr/bin/sh') return true;
      if (/\$\{/.test(value)) {
        parsed.effects.add('exec:arbitrary');
        return false;
      }
      parsed.effects.add('exec:file');
      parsed.reads.push({ kind: 'static', value: value.includes('/') ? (resolvePath(dir, value, call.home) ?? value) : value });
      return false;
    };
    let walked = true;
    for (const dir of dirs) {
      const npmrc = text(`${dir === '/' ? '' : dir}/.npmrc`);
      if (npmrc !== undefined) {
        const entries = npmrcEntries(npmrc);
        // npm expands `${VAR}` in a key too (`script-${X?}shell`), so it may be any; and it may read more config
        // from elsewhere (`userconfig`, `globalconfig`). A registry's (`//${HOST}/:_authToken`) is only its credentials.
        if (entries.some(([key]) => key.includes('${') && !/^(\/\/|@)/.test(key))) {
          parsed.effects.add('exec:arbitrary');
          walked = false;
        }
        if (entries.some(([key]) => key === 'userconfig' || key === 'globalconfig')) {
          parsed.effects.add('exec:file');
          walked = false;
        }
        const options = entries.findLast(([key]) => key === 'node-options')?.[1];
        if (options !== undefined && !harmlessNodeOptions(options)) parsed.effects.add('exec:file');
        const value = entries.findLast(([key]) => key === 'script-shell')?.[1];
        if (value !== undefined && !shell(value, dir)) walked = false;
        // pnpm's shell emulator runs scripts in a shell of its own, which reads them differently (no comments).
        if (program === 'pnpm' && entries.some(([key]) => key === 'shell-emulator')) {
          parsed.effects.add('exec:arbitrary');
          walked = false;
        }
        if (entries.some(([key]) => key === 'workspace' || key === 'workspaces' || key === 'include-workspace-root')) {
          parsed.effects.add('exec:file');
          walked = false;
        }
      }
      if (program !== 'pnpm') continue;
      const yaml = text(`${dir === '/' ? '' : dir}/pnpm-workspace.yaml`);
      // A double-quoted YAML string decodes escapes, so a key may be spelled in them (`"script\x53hell"`).
      if (yaml !== undefined && /"(?:[^"\\\n]|\\[^\n])*\\/.test(yaml)) {
        parsed.effects.add('exec:arbitrary');
        walked = false;
      }
      if (yaml !== undefined && /node-?options/i.test(yaml)) {
        const entry = /^nodeOptions[ \t]*:[ \t]*(["']?)([^"'#\n]*)\1[ \t]*(#.*)?$/m.exec(yaml);
        if (!entry || !harmlessNodeOptions(entry[2]!)) parsed.effects.add('exec:file');
      }
      if (yaml !== undefined && /shell-?emulator/i.test(yaml)) {
        parsed.effects.add('exec:arbitrary');
        walked = false;
      }
      if (yaml === undefined || !/script-?shell/i.test(yaml)) continue;
      // Only `scriptShell: value` on a line of its own is read; any other mention of it may name any shell.
      const entry = /^scriptShell[ \t]*:[ \t]*(["']?)([^"'#\s]*)\1[ \t]*(#.*)?$/m.exec(yaml);
      if (!entry) parsed.effects.add('exec:arbitrary');
      if (!entry || !shell(entry[2]!, dir)) walked = false;
    }
    return walked;
  }

  /**
   * Whether bun runs scripts with the system's shell, as they're walked: not when the project's `bunfig.toml` sets
   * `[run] shell` to anything but `"system"`. A mention of a shell elsewhere in it, or an escape that may spell one in
   * a key, may set it too.
   */
  /**
   * Whether `bunfig.toml` in `cwd` has bun preload code from outside the project, or (`test`) look for tests there: a
   * `preload` or `[test]` `root` path that's absolute, under `~` or leads up. One that can't be read may.
   */
  bunfigLoadsOutside(cwd: string, test: boolean, ctx: Context, call: Call): boolean {
    const path = `${cwd}/bunfig.toml`;
    if (this.files!.readFile(path) === null && this.changed(path, ctx, 'contents') === false) return false;
    const text = this.read(path, ctx, call);
    if (text === undefined || /\\[uU]/.test(text)) return true;
    let section = '';
    let open = false;
    for (const line of text.split(/\r?\n/)) {
      const header = /^\s*\[\s*([^\]]*?)\s*\]/.exec(line);
      if (header && !open) {
        section = header[1]!.replace(/["']/g, '').toLowerCase();
        continue;
      }
      const key = /^\s*["']?([\w.-]+)["']?\s*=/.exec(line)?.[1]?.toLowerCase();
      if (key !== undefined) open = false;
      const loads =
        open ||
        (key !== undefined &&
          (key === 'preload' || key === 'test.preload' || (test && (key === 'root' || key === 'test.root'))) &&
          (section === '' || (section === 'test' && test)));
      if (!loads) continue;
      // An array may go on over lines.
      open = (line.match(/\[/g)?.length ?? 0) > (line.match(/]/g)?.length ?? 0) || (open && !line.includes(']'));
      if ([...line.matchAll(/["']([^"']*)["']/g)].some(([, value]) => /^(\/|~|\.\.(\/|$))|\/\.\.(\/|$)|^[A-Za-z]:/.test(value!)))
        return true;
    }
    return false;
  }

  bunSystemShell(cwd: string, ctx: Context, call: Call): boolean {
    const path = `${cwd}/bunfig.toml`;
    if (this.files!.readFile(path) === null && this.changed(path, ctx, 'contents') === false) return true;
    const text = this.read(path, ctx, call);
    if (text === undefined) return false;
    if (/\\[uU]/.test(text)) return false;
    return text
      .split(/\r?\n/)
      .filter((line) => /shell/i.test(line))
      .every((line) => /^\s*shell\s*=\s*(["'])system\1\s*(#.*)?$/.test(line));
  }

  /**
   * Whether pnpm installs before it runs in `cwd`: where it installs (the workspace root a `pnpm-workspace.yaml` marks,
   * up to HOME, else `cwd`) has no `node_modules/.modules.yaml`, or that isn't known.
   */
  pnpmInstalls(cwd: string, ctx: Context, call: Call): boolean {
    let root = cwd;
    for (let dir = cwd; dir !== call.home;) {
      const workspace = `${dir === '/' ? '' : dir}/pnpm-workspace.yaml`;
      // Read as `scriptShell` reads it, which makes a finding of one that isn't known.
      if (this.files!.readFile(workspace) !== null || this.changed(workspace, ctx, 'contents') !== false) {
        root = dir;
        break;
      }
      const parent = dir.slice(0, dir.lastIndexOf('/')) || '/';
      if (parent === dir) break;
      dir = parent;
    }
    return this.exists(`${root === '/' ? '' : root}/node_modules/.modules.yaml`, ctx, call) !== true;
  }

  /** The scripts in the package.json in `cwd`, or `undefined` when they can't be read (a finding says why). */
  manifestScripts(cwd: string, ctx: Context, call: Call): Record<string, unknown> | undefined {
    const path = `${cwd}/package.json`;
    // Without one here, the package manager looks in the directories above.
    const absent = this.files!.readFile(path) === null && this.changed(path, ctx, 'contents') === false;
    const manifest = this.read(path, ctx, call);
    if (manifest === undefined) {
      if (!absent) return undefined;
      this.finding(ctx, 'exec-config', `No package.json in ${cwd}; the scripts of one above it cannot be inspected`, call.span);
      return undefined;
    }
    let packageJson: unknown;
    try {
      packageJson = JSON.parse(manifest);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      this.finding(ctx, 'exec-config', 'package.json is invalid JSON; its scripts cannot be inspected', call.span);
      return undefined;
    }
    // bun takes the first of a key given twice, and npm (as JSON.parse) the last.
    if (repeatsKey(manifest)) {
      this.finding(ctx, 'exec-config', 'package.json gives a key twice, which package managers read differently', call.span);
      return undefined;
    }
    if (typeof packageJson !== 'object' || packageJson === null || Array.isArray(packageJson)) {
      this.finding(ctx, 'exec-config', 'package.json is not an object; its scripts cannot be inspected', call.span);
      return undefined;
    }
    if (!('scripts' in packageJson) || packageJson.scripts === undefined) return {};
    const { scripts } = packageJson;
    if (typeof scripts === 'object' && scripts !== null && !Array.isArray(scripts)) return scripts as Record<string, unknown>;
    this.finding(ctx, 'exec-config', 'package.json scripts are not a readable object', call.span);
    return undefined;
  }

  sshConfig(path: string, cwd: string | undefined, state: State, ctx: Context, call: Call, visited: Set<string>, depth: number): void {
    if (!this.files || visited.has(path)) return;
    if (depth > 16) return this.finding(ctx, 'exec-config', 'SSH config includes exceed the analysis limit', call.span);
    visited.add(path);
    const text = this.read(path, ctx, call);
    if (text === undefined) return;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const [directive, ...rest] = line.split(/\s+/);
      const value = rest.join(' ').replace(/^(['"])(.*)\1$/, '$2');
      if (/^(?:ProxyCommand|LocalCommand|KnownHostsCommand)$/i.test(directive!)) {
        this.code(value, childState(state, cwd), ctx, call, `ssh ${directive}`);
      } else if (/^Match$/i.test(directive!) && /^exec\s+/i.test(value)) {
        this.code(value.replace(/^exec\s+/i, '').replace(/^(['"])(.*)\1$/, '$2'), childState(state, cwd), ctx, call, 'ssh Match exec');
      } else if (/^Include$/i.test(directive!)) {
        if (/[*?[]/.test(value)) {
          this.finding(ctx, 'exec-config', `SSH config include has a glob: ${value}`, call.span);
        } else {
          this.sshConfig(
            resolvePath(path.slice(0, Math.max(0, path.lastIndexOf('/'))), value) ?? value,
            cwd,
            state,
            ctx,
            call,
            visited,
            depth + 1,
          );
        }
      }
    }
  }

  /** Code that runs later (a trap action, a prompt string) is set in `slots`, in place of what they held. */
  later(state: State, slots: string[], label: string, text: string, call: Call, walk: Later['walk']): void {
    const later: Later = { key: `${label}\0${call.span.join()}\0${text}`, walk };
    for (const slot of slots) state.later.set(slot, [later]);
  }

  /**
   * A point between two commands, where code set to run later may run (a signal, a failing command, `set -x`): any
   * number of times, each in the state it finds, leaving its changes behind. It's walked in every state it may find
   * until what it leaves settles. A state it was already walked in isn't walked again.
   */
  between(state: State, ctx: Context): void {
    if (state.later.size === 0) return;
    for (let i = 0; ; i++) {
      const before = clone(state);
      for (const later of new Map([...state.later.values()].flat().map((later) => [later.key, later])).values()) {
        if (this.running.has(later.key)) continue;
        const key = `${later.key}\0${[...this.running].join('\0')}\0${this.writes}\0${ctx.calls.length > 0}\0${this.stateKey(state)}`;
        const ran = this.ran.get(`${key}\0loud`) ?? (ctx.silent ? this.ran.get(`${key}\0silent`) : undefined);
        if (ran) {
          join(state, ran);
          continue;
        }
        const after = clone(state);
        this.running.add(later.key);
        later.walk(after, ctx);
        this.running.delete(later.key);
        this.ran.set(`${key}\0${ctx.silent ? 'silent' : 'loud'}`, after);
        join(state, after);
      }
      if (equal(before, state)) return;
      if (i === maxIterations)
        return this.alarm('Code that runs later changes more than the analysis follows', ctx.outer ?? [0, ctx.source.length]);
    }
  }

  parse(text: string): ParsedScript {
    const known = this.scripts.get(text);
    if (known) return known;
    const script = parse(text);
    this.scripts.set(text, script);
    return script;
  }

  /**
   * Code in a string (`bash -c`, `eval`, `trap`, an alias): parsed and walked in `state`. `late` when Bash runs it as a
   * substitution (`compgen -C`): see `Context`. `files` are the files each command in it has open, which only code
   * the shell runs itself (`eval`) inherits from the command that runs it.
   */
  code(
    text: string,
    state: State,
    ctx: Context,
    call: Call,
    label: string,
    open = false,
    late = false,
    files: { writes: Arg[]; reads: Arg[] } = { writes: [], reads: [] },
  ): void {
    if (ctx.depth >= this.maxDepth)
      return this.finding(ctx, 'too-deep', `Code nests deeper than the analysis follows (${label})`, call.span);
    if (opensOutputs.test(text)) this.outputsRead = true;
    this.script(this.parse(text), state, {
      ...ctx,
      source: text,
      outer: call.span,
      nesting: [...ctx.nesting, label],
      depth: ctx.depth + 1,
      writes: files.writes,
      reads: files.reads,
      open: ctx.open || open,
      late,
      quoted: false,
      after: undefined,
    });
  }

  /**
   * Code `sh` runs is walked as Bash in POSIX mode reads it. Where `sh` is dash, Bash's own syntax means something else
   * (`&>` runs in the background, `((` opens two subshells, `$'…'` is no string): a finding, as what runs isn't known.
   */
  dashSyntax(text: string, ctx: Context, call: Call, label: string): void {
    if (bashOnly.test(text) || bashBuiltins.test(text) || dashAliasOptions.test(text))
      this.finding(ctx, 'unknown-syntax', `${label} runs code \`sh\` may read otherwise than Bash`, call.span);
  }

  /**
   * `variable` set to `value`, in the shell itself (`shell`) or in the environment of what it runs. Some variables
   * change what runs, a finding. Prompt strings and `PROMPT_COMMAND` hold code, which is walked when it's known: in
   * the shell, as code that runs later (see `between`); for what it runs, now. An integer variable's value is
   * evaluated first when Bash itself assigns it (`bash`); the result is what it holds.
   */
  assigned(variable: string, value: Value, state: State, ctx: Context, call: Call, shell: boolean, bash = true): Value {
    // Through a nameref, the assignment lands on whichever variable it names.
    if (bash && state.refs.has(variable)) {
      this.anyVariable(state, ctx, call, `${variable} may be a nameref: assigning it sets another variable`);
      return { kind: 'dynamic' };
    }
    // Bash enters POSIX mode again, turning expand_aliases on, even when it was in it.
    if (shell && variable === 'POSIXLY_CORRECT') {
      state.posix = true;
      state.expandAliases = true;
    }
    // Their elements are the alias table and the `hash` table.
    if (bash && variable === 'BASH_ALIASES') state.aliasesUnknown = true;
    if (bash && variable === 'BASH_CMDS') {
      for (const name of state.hashed.keys()) state.hashed.set(name, undefined);
      state.hashUnknown = true;
    }
    if (variable === 'BASH_COMPAT') {
      this.finding(
        ctx,
        'unknown-syntax',
        "BASH_COMPAT changes how Bash reads or expands code, which the analysis doesn't follow",
        call.span,
      );
    }
    if (shell && bash) exportAll(state, variable, state.exported, state.maybeExported);
    const prompt = /^PS[0124]$/.test(variable);
    if ((prompt || variable === 'PROMPT_COMMAND') && value.kind === 'static') {
      const text = value.value;
      const walk: Later['walk'] = (s, at) =>
        prompt ? this.prompt(text, s, runningAt(ctx, at), call, variable) : this.code(text, s, runningAt(ctx, at), call, variable);
      if (shell) this.later(state, [variable], variable, text, call, walk);
      else walk(clone(state), ctx);
    } else if (prompt || variable === 'PROMPT_COMMAND') {
      this.finding(ctx, 'dynamic-script', `${variable} is set to code only known at run time`, call.span);
    } else if (sensitive.test(variable)) {
      this.finding(ctx, 'sensitive-variable', `Setting ${variable} changes what runs or how`, call.span);
    } else if (/^(LC_ALL|LC_CTYPE|LANG)$/.test(variable) && !(value.kind === 'static' && plainCharset.test(value.value))) {
      // In BIG5, Shift JIS or GBK a character's second byte may be a backslash or a quote: Bash, which reads code a
      // character at a time, then ends a string where the parser doesn't (`LC_ALL=zh_TW.BIG5`, then `echo "両\"; x; #"`).
      this.finding(
        ctx,
        'sensitive-variable',
        `Setting ${variable} to a locale that may not be UTF-8 changes how Bash reads code`,
        call.span,
      );
    }
    // A command's temporary environment takes no case attribute (`declare -u x; x=ab eval 'echo $x'` prints `ab`), nor
    // what a function it calls assigns to one of them, but what a builtin keeps of it does (`x=ab export x`): either
    // may be what's read.
    if (bash && state.cases.has(variable))
      value = !shell || ctx.temporary?.has(variable) ? { kind: 'dynamic' } : cased(value, state.cases.get(variable));
    if (!bash || !state.integers.has(variable)) return value;
    // An integer variable evaluates what it's assigned as arithmetic, so that's what it holds.
    // One that may not have the attribute may hold the text itself, which arithmetic later evaluates as it is then.
    const sure = !state.maybeIntegers.has(variable);
    if (value.kind === 'static') {
      const numeric = this.arithmeticText(value.value, state, ctx, value.value, call.span);
      return { kind: 'dynamic', ...(numeric && sure ? { numeric: true } : {}) };
    }
    if (value.numeric) return value;
    this.finding(
      ctx,
      'dynamic-arithmetic',
      `${variable} is an integer variable, and is assigned a value only known at run time`,
      call.span,
    );
    return { kind: 'dynamic' };
  }

  /**
   * A variable named only at run time is assigned or unset (`printf -v "$name"`, a nameref): it may be any of them, so
   * every value is unknown, and so are the alias and `hash` tables, POSIX mode, and the code `PS4` holds. The name may
   * have a subscript, which Bash expands: code only known at run time.
   */
  anyVariable(state: State, ctx: Context, call: Call, message: string): void {
    this.finding(ctx, 'sensitive-variable', message, call.span);
    this.finding(ctx, 'dynamic-script', 'A variable named only at run time may have a subscript with code in it', call.span);
    for (const name of state.vars.keys()) state.vars.set(name, { kind: 'dynamic' });
    state.aliasesUnknown = true;
    for (const name of state.hashed.keys()) state.hashed.set(name, undefined);
    state.hashUnknown = true;
    maybePosix(state, true);
    const prompt: Later = {
      key: `PS4\0${call.span.join()}\0unknown`,
      walk: (_, at) => this.finding({ ...ctx, silent: at.silent }, 'dynamic-script', 'PS4 may hold code only known at run time', call.span),
    };
    const set = state.later.get('PS4') ?? [];
    if (!set.some((later) => later.key === prompt.key)) state.later.set('PS4', [...set, prompt]);
  }

  /**
   * Text expanded like a here-document's body (a prompt string): the substitutions in it run. `doubleQuoted`: as a
   * double-quoted string's, which is the same but for `"`, and how the parser reads `'` in `${…}`. `'list'`: a list
   * given to an array (`(a $(ls) <(ls))`), whose words are read as a command's, process substitutions and all.
   */
  expansions(text: string, state: State, ctx: Context, call: Call, label: string, doubleQuoted: boolean | 'list' = false): void {
    if (ctx.depth >= this.maxDepth)
      return this.finding(ctx, 'too-deep', `Code nests deeper than the analysis follows (${label})`, call.span);
    let delimiter = 'BASH_GATE_EOF';
    while (text.split('\n').includes(delimiter)) delimiter += '_';
    const source =
      doubleQuoted === 'list' ? `BASH_GATE_LIST=${text}\n` : doubleQuoted ? `: "${text}"\n` : `: <<${delimiter}\n${text}\n${delimiter}\n`;
    const script = this.parse(source);
    const inner = {
      ...ctx,
      source,
      outer: call.span,
      nesting: [...ctx.nesting, label],
      depth: ctx.depth + 1,
      writes: [],
      reads: [],
      late: true,
      quoted: false,
    };
    for (const error of script.errors ?? []) this.finding(inner, 'parse-error', `Parse error: ${error.message}`, call.span);
    this.carriageReturn(source, inner);
    this.joinedOperator(source, inner);
    this.substitutions(script.commands, state, inner);
    // A prompt string (`PS4` under `set -x`, `${x@P}`) shows the variables it expands.
    this.secretsIn(script.commands, state, inner, { pos: call.span[0], end: call.span[1] });
  }

  /**
   * Git Bash (Bash on Windows) drops a carriage return from code it parses, where the parser reads it as Bash on Linux
   * does: part of a word.
   */
  carriageReturn(code: string, ctx: Context): void {
    const at = code.indexOf('\r');
    if (at !== -1) this.finding(ctx, 'parse-error', 'A carriage return in code: Git Bash drops it, Bash on Linux keeps it', [at, at + 1]);
  }

  /**
   * Bash takes a backslash and newline out before it reads an operator, and the parser after: `(\`, a newline and `(`
   * is `((` to Bash, `<<\`, a newline and `-EOF` is `<<-EOF`, and `$\`, a newline and a name is that variable, in a
   * here-document too. A number or `{name}` joined to a redirection is its descriptor, and no word of the command:
   * `awk 2\`, a newline and `>/dev/null 'BEGIN{…}'` runs the program.
   */
  joinedOperator(code: string, ctx: Context): void {
    this.waitingBody(code, ctx);
    // As Bash reads the two below: with continued lines joined.
    const joined = code.replaceAll('\\\n', '');
    // `{a['$(ls)']}>f` names a descriptor's variable to Bash, which evaluates the subscript, quotes and all; the parser
    // reads a word and a redirection.
    const named = /\{[A-Za-z_]\w*\[[^\n]*["'$`\\][^\n]*\]\}[<>]/.exec(joined);
    if (named) {
      const at: [number, number] = [named.index, named.index + named[0].length];
      this.finding(ctx, 'parse-error', "A descriptor's variable with a subscript Bash expands, which the parser read as a word", at);
    }
    const group = extglobSplit(joined);
    if (group) {
      const at: [number, number] = [Math.min(group[0], code.length), Math.min(group[1], code.length)];
      this.finding(ctx, 'parse-error', 'An expansion in an extglob group, which Bash ends at the `)` that balances it', at);
    }
    const split = /[()<>&|;]\\\n(?:\\\n)*[()<>&|;]|<<\\\n(?:\\\n)*-|\$\\\n|[\d}]\\\n(?:\\\n)*[<>]/.exec(code);
    if (!split) return;
    const where: [number, number] = [split.index, split.index + split[0].length];
    this.finding(ctx, 'parse-error', 'A line continuation inside an operator or after a `$`, which Bash joins first', where);
  }

  /**
   * Bash reads a waiting here-document's body at the first line break, also one inside `[[ … ]]` or an array's list,
   * where the parser reads it after the `]]` or the `)`: in `cat <<! ; [[ -n x ||`, the next line is the body's end to
   * Bash and a word of the test to the parser, and they part on which later lines are commands. Counted by the line's
   * text, so a quote or a `$` after the opening, which may hide its close, is taken as none.
   */
  waitingBody(code: string, ctx: Context): void {
    let start = 0;
    // Bash joins continued lines first: `cat <<\`, a newline and `: ; a=(` is one line.
    const joined = code.replaceAll('\\\n', '');
    const span = (from: number, to: number): [number, number] => {
      const shift = (at: number) => at + (code.length - joined.length) * Number(at > 0);
      return [Math.min(from, code.length), Math.min(shift(to), code.length)];
    };
    for (const line of joined.split('\n').slice(0, -1)) {
      const opened = /<<(?!<)/.exec(line);
      const rest = opened ? line.slice(opened.index) : '';
      const test = rest.indexOf('[[');
      const list = rest.indexOf('=(');
      const unsure = (from: number) => /["'\\$`]/.test(rest.slice(from));
      const open =
        (test !== -1 && (!rest.slice(test).includes(']]') || unsure(test))) ||
        (list !== -1 && (rest.slice(list).split('(').length !== rest.slice(list).split(')').length || unsure(list)));
      if (open) {
        this.finding(
          ctx,
          'parse-error',
          'A here-document waits for its body where a line ends inside `[[ … ]]` or an array, which Bash reads there',
          span(start + opened!.index, start + line.length),
        );
        return;
      }
      start += line.length + 1;
    }
  }

  /**
   * `args` with the words a run adds after them (`xargs`, a callback's arguments), so that they're read as the rest
   * are: one may be an option, a file the program writes, or the command a wrapper runs.
   */
  withAppended(args: Arg[], ctx: Context, call: Call): Arg[] {
    return (call.open || ctx.open) && args.at(-1) !== appended ? [...args, appended] : args;
  }

  emit(
    ctx: Context,
    call: Call,
    program: string | null,
    kind: Invocation['kind'],
    argv: Arg[],
    parsed: Parsed,
    path?: string,
  ): Invocation | undefined {
    if (ctx.silent) return undefined;
    const writes = [...parsed.writes, ...this.copiedOnto(program, parsed, call, ctx), ...call.writes, ...ctx.writes];
    const reads = [...parsed.reads, ...call.reads, ...ctx.reads];
    // Its redirections' effects are the invocation's, not its spec's: they name where they write.
    const effects = new Set(parsed.effects);
    if (call.writes.length > 0 || ctx.writes.length > 0) effects.add('fs:write');
    if (call.reads.length > 0 || ctx.reads.length > 0) effects.add('fs:read');
    // Bash opens `/dev/tcp/host/port` (and udp) as a connection, not a file: a name only known at run time may be one.
    const redirected = [...call.reads, ...call.writes, ...ctx.reads, ...ctx.writes];
    if (redirected.some((arg) => socket(arg.kind === 'static' ? arg.value : arg.prefix, arg.kind === 'dynamic'))) effects.add('network');
    const globbed = [...parsed.positionals, ...reads].flatMap((arg): Arg[] => {
      const dir = globDirectory(arg);
      return dir === undefined ? [] : [{ kind: 'static', value: dir }];
    });
    const unsure = new Set<string>();
    this.carriesSecrets(program, parsed, writes, ctx, call);
    const realpaths = this.files ? this.realpaths([...parsed.positionals, ...reads, ...writes, ...globbed], ctx, call, unsure) : undefined;
    const held = this.files ? this.secretHolders(program, parsed, reads, realpaths, ctx, call) : undefined;
    const redirectedReads = [...call.reads, ...ctx.reads];
    if (this.readsSecrets(program, argv, parsed, redirectedReads, call, realpaths, held, unsure)) effects.add('secrets:read');
    // Where the shell is isn't known (`cd src; cat ../docs/*`): what the filesystem shows from each directory it may
    // be in, and from the root for a path that names its own.
    if (this.files && call.cwd === undefined) {
      const places = new Set(['/']);
      for (const entry of call.entered ?? []) {
        const dir = entry.replace(/^(\?\/)+/, '');
        if (entry === anywhere || !dir.startsWith('/')) continue;
        // One a pattern names (`cd */`) is each directory the listings show it matches, where there are listings.
        const matched = !/[*?[\\]/.test(dir) ? [dir] : this.files.lists ? this.globMatches(dir, !!call.dots) : [];
        if (matched === undefined || places.size + matched.length > 64) effects.add('secrets:read');
        else for (const each of matched) places.add(each);
      }
      for (const cwd of places) {
        const there = { ...call, cwd };
        const unsureThere = new Set<string>();
        const real = this.realpaths([...parsed.positionals, ...reads, ...writes, ...globbed], ctx, there, unsureThere);
        const heldThere = this.secretHolders(program, parsed, reads, real, ctx, there);
        if (this.readsSecrets(program, argv, parsed, redirectedReads, there, real, heldThere, unsureThere)) effects.add('secrets:read');
      }
    }
    // A secret it only expands in part (`echo ${#GITHUB_TOKEN}`) it doesn't print whole, unless it reads one otherwise.
    const whole =
      !call.partial || this.readsSecrets(program, argv, parsed, redirectedReads, { ...call, secrets: undefined }, realpaths, held, unsure);
    if (effects.has('secrets:read') && whole && copies(program, argv, parsed)) effects.add('secrets:print');
    if (ctx.captured) effects.delete('secrets:print');
    // Under `set -x`, Bash traces each expansion to the script's error output, whatever the command's output does.
    if (call.secrets === 'traced' && !call.partial) effects.add('secrets:print');
    const open = call.open || ctx.open;
    const invocation: Invocation = {
      program,
      ...(path ? { path } : {}),
      kind,
      argv,
      subcommands: parsed.subcommands,
      ...(parsed.unknownSubcommand ? { unknownSubcommand: parsed.unknownSubcommand } : {}),
      options: parsed.options,
      unknownOptions: parsed.unknownOptions,
      positionals: parsed.positionals,
      maybeOptions: parsed.maybeOptions || open,
      open,
      ...(call.unplaced ? { unplaced: true as const } : {}),
      specified: !!program && !!specFor(program),
      effects: [...effects],
      reads,
      writes,
      outputs: parsed.writes,
      cwd: call.cwd,
      ...(call.home ? { home: call.home } : {}),
      ...(realpaths ? { realpaths } : {}),
      via: ctx.via,
      nesting: ctx.nesting,
      shape: '',
      span: call.span,
      text: this.analysis.source.slice(call.span[0], call.span[1]),
    };
    invocation.shape = shape(invocation);
    const { dryRun } = parsed;
    if (dryRun) {
      const beside = [...effects].filter((effect) => !dryRun.rehearsal.has(effect));
      invocation.dryRun = rehearsal(argv, program, dryRun, beside);
    }
    if (this.running.size > 0) {
      const key = JSON.stringify(invocation);
      if (this.emitted.has(key)) return undefined;
      this.emitted.add(key);
    }
    if (this.again?.has(JSON.stringify(invocation))) return undefined;
    this.analysis.invocations.push(invocation);
    return invocation;
  }

  /**
   * Whether code expands a variable that may hold a secret: one named like one, a nameref (which may name one), or one
   * named by another's value (`${!x}`) that is, or is only known at run time.
   */
  expandsSecret(nodes: readonly SyntaxNode[], state: State, whole = false): boolean {
    const lookup = lookupIn(state);
    const secret = (name: string) => secretVariable(name) || state.refs.has(name) || state.secretVars.has(name);
    return nodes.some((node) =>
      expandedNames(node).some(({ name, indirect, arithmetic, partial }) => {
        if (whole && partial) return false;
        if (arithmetic) return this.evaluatesSecret(name, state);
        if (!indirect) return secret(name);
        const value = lookup(name);
        return secret(name) || value?.kind !== 'static' || secret(value.value.replace(/\[.*$/s, ''));
      }),
    );
  }

  /**
   * Whether arithmetic evaluating a name reaches a secret, whose value its error message shows (`$(( GITHUB_TOKEN ))`):
   * the name is one, or its known value names one in turn (`x=GITHUB_TOKEN; $(( x ))`).
   */
  evaluatesSecret(name: string, state: State, seen = new Set<string>()): boolean {
    if (secretVariable(name) || state.refs.has(name) || state.secretVars.has(name)) return true;
    const value = lookupIn(state)(name);
    if (value?.kind !== 'static' || seen.has(name) || seen.size > 16) return false;
    return arithmeticNames(value.value).some((inner) => this.evaluatesSecret(inner, state, new Set([...seen, name])));
  }

  /**
   * What an integer variable is assigned is arithmetic: `declare -i n=GITHUB_TOKEN`, or `n=GITHUB_TOKEN` once n is one.
   */
  assignsSecretInteger(assignments: Assignment[], argv: Arg[], state: State): boolean {
    const evaluated = (text: string) => arithmeticNames(text).some((name) => this.evaluatesSecret(name, state));
    const integers = assignments.filter(
      ({ name, value }) => (state.integers.has(name) || state.maybeIntegers.has(name)) && value.type !== 'ArrayValue',
    );
    if (integers.some(({ value }) => value.type !== 'ArrayValue' && evaluated(value.value))) return true;
    const [head, ...args] = argv;
    if (head?.kind !== 'static' || !/^(declare|typeset|local|export|readonly)$/.test(head.value)) return false;
    if (!args.some((arg) => arg.kind === 'static' && /^-\w*i/.test(arg.value))) return false;
    return args.some((arg) => arg.kind === 'static' && arg.value.includes('=') && evaluated(arg.value.slice(arg.value.indexOf('=') + 1)));
  }

  /**
   * Code that isn't a command but expands a secret (`a=$TOKEN`, `for x in $TOKEN`, `(( TOKEN ))`): a `:` that reads
   * it, which the verdict sees. A test (`tested`) shows it only under `set -x`.
   */
  secretsIn(nodes: readonly SyntaxNode[], state: State, ctx: Context, node: { pos: number; end: number }, tested = false): void {
    if (tested && option(state, 'xtrace') === false) return;
    if (!this.expandsSecret(nodes, state)) return;
    this.emit(ctx, { ...this.at(ctx, state, node), secrets: true }, ':', 'builtin', [{ kind: 'static', value: ':' }], emptyParsed());
  }

  /**
   * Whether an invocation reads secrets: it expands a variable that may hold one (but only tests it, with `test`, and
   * not as a number or under `set -x`), prints the environment, or reads or names a file that holds them, as written,
   * resolved or where it really is, or at a git revision (`HEAD:.env`). A program that doesn't read what its arguments
   * name (`ls`, `rm`) is judged by its redirections alone.
   */
  readsSecrets(
    program: string | null,
    argv: Arg[],
    parsed: Parsed,
    redirected: Arg[],
    call: Call,
    realpaths: Record<string, string | null> | undefined,
    held?: Set<string>,
    unsure?: Set<string>,
  ): boolean {
    if (parsed.effects.has('secrets:read')) return true;
    // What the filesystem shows holds a secret, of what it reads: a git config with a credential, a directory it reads
    // whole that holds a secret file.
    if (held && held.size > 0) return true;
    if (call.secrets === 'traced' || (call.secrets && !(program === '[' && quietTest(argv)))) return true;
    if (printsEnvironment(program, argv, parsed.nested.length > 0)) return true;
    const secret = (arg: Arg, short = true) => {
      if (arg.kind === 'dynamic') {
        if (arg.reason === 'glob') {
          // Through a symlinked directory, where it really is (`awsdir/*`, with awsdir `~/.aws`).
          const dir = globDirectory(arg);
          const real = dir === undefined ? undefined : realpaths?.[resolvePath(call.cwd, dir, call.home) ?? ''];
          if (typeof real === 'string' && arg.pattern !== undefined && secretGlob(real + arg.pattern.slice(dir!.length), call.dots))
            return true;
          // A pattern from a directory a `cd` may have reached: `cd ~/.ssh; cat my*`.
          const pattern = arg.pattern;
          if (call.cwd === undefined && pattern !== undefined && !/^[/~]/.test(pattern)) {
            for (const entry of call.entered ?? []) {
              if (entry === anywhere) return true;
              const dir = entry.startsWith(guess) ? entry.replace(/^(\?\/)+/, '') : entry;
              const named = /[*?[]/.test(dir) ? secretDirectories(dir, call.dots) : [dir];
              if (named.some((under) => secretGlob(`${under}/${pattern.replace(/^(\.\/)+/, '')}`, call.dots))) return true;
            }
          }
          return globSecret(arg, call.dots, call.cwd, call.home, call.cwd === undefined);
        }
        // A name only known at run time, from a substitution, input, a variable or an argument, may be a secret's,
        // unless what's known of its end rules that out (`"$name.ts"`). A number is no file's name.
        const end = knownEnd(arg.text);
        return end !== null && secretSuffix(end);
      }
      const resolved = resolvePath(call.cwd, arg.value, call.home);
      // A directory a tilde names that isn't placed (`~-/x`) may be any, as a name only known at run time; and so may
      // the one a relative name is in, where the working directory isn't known (`cd ~/.aws; cat credentials`).
      // And so may the directory a descriptor is open on, or a process is in: `cat /dev/fd/3/credentials 3< ~/.aws`,
      // `cd ~/.aws; cat /proc/self/cwd/credentials`.
      const rest =
        tildeRest(arg.value, call.cwd) ??
        descriptorRest(arg.value) ??
        (call.cwd === undefined && !/^[/~]/.test(arg.value) ? `/${arg.value}` : undefined);
      if (rest !== undefined && secretSuffix(foldedRest(rest))) return true;
      // A relative name where the directory is one of those a `cd` named, which may have failed: `cd ~/.ssh; cat mykey`.
      const relative = /^~\+(\/|$)/.test(arg.value) ? `.${arg.value.slice(2)}` : /^[/~]/.test(arg.value) ? undefined : arg.value;
      if (call.cwd === undefined && relative !== undefined) {
        for (const entry of call.entered ?? []) {
          if (entry === anywhere) return true;
          const dir = entry.replace(/^(\?\/)+/, '');
          const there = resolvePath(dir, relative, call.home) ?? `${dir}/${relative}`;
          if (secretFile(there, short) || (relative === '.' && secretDirectory(there))) return true;
          // A directory named by a pattern (`cd ~/.ss?`) is any it matches.
          if (/[*?[]/.test(dir) && secretDirectories(dir, call.dots).some((named) => secretFile(`${named}/${relative}`, short)))
            return true;
        }
      }
      const real = resolved && realpaths?.[resolved];
      // Where it really is may be anywhere (a symlink a checkout brought in): any file, a secret among them.
      if (resolved !== undefined && unsure?.has(resolved)) return true;
      // `HEAD:.env`, `:.env`, and a stage of the index, `:0:.env`.
      const revision = arg.value.replace(/^:[0-3]:/, ':');
      // The commit's own part may hold a colon (`HEAD^{/feat:}:.env`, `HEAD@{10:00}:.env`): the path is after any of them.
      const revised = program === 'git' ? [...revision.matchAll(/:/g)].map((colon) => revision.slice(colon.index + 1)) : [];
      // A pathspec, past its magic (`:(top).env`, `:!x`): a glob whose `*` matches dots and slashes (`.e*`).
      const pathspec = program === 'git' ? arg.value.replace(/^:(\([^)]*\)|[!^/]+)/, '') : undefined;
      if (pathspec !== undefined && (secretFile(pathspec, false) || (/[*?[\\]/.test(pathspec) && secretGlob(pathspec, true)))) return true;
      // With no directory known, a process's environment by its own name (`cd /proc/$$ && cat environ`). And by a
      // `..` that leaves a link into `/proc` (`/dev/fd/../environ`, where `/dev/fd` is `/proc/self/fd`).
      // And from a directory under `/proc` or `/dev`, where a name there may be a link (`cd /proc/thread-self && cat
      // ../../environ`, which is `/proc/self/environ`).
      // And under a name there that may be a descriptor opened on such a directory (`cat /dev/fd/3/environ 3< /proc/self`).
      const linked = call.cwd !== undefined && /^\/(proc|dev)(\/|$)/.test(call.cwd);
      if (
        /(^|\/)environ$/.test(arg.value) &&
        (resolved === undefined || /^\/(proc|dev)\//.test(resolved) || linked || followsLinks(arg.value))
      )
        return true;
      return [arg.value, resolved, real, ...revised].some((path) => typeof path === 'string' && secretFile(path, short));
    };
    if (redirected.some((arg) => secret(arg))) return true;
    // A directory opened on a descriptor is read through it: `grep -r . /dev/fd/3 3< ~/.aws`.
    const opened = redirected.map((arg) => (arg.kind === 'static' ? resolvePath(call.cwd, arg.value, call.home) : undefined));
    if (opened.some((path) => path !== undefined && secretDirectory(path))) return true;
    // A file that lists names is printed whole in the error when it holds none (`du --files0-from=.env`), whatever the
    // program does with the names.
    const lists = ['--files0-from', '-files0-from'].flatMap((name) => parsed.options[name] ?? []).filter((value) => value !== true);
    if (lists.some((arg) => secret(arg))) return true;
    if (program !== null && contentBlind.test(program)) return false;
    // git's words are revisions as often as paths: `HEAD~1` is no short name. Some of its commands only name files
    // (`git ls-files .env`), and `config --file` reads the file it names as well as writing it.
    const command = parsed.subcommands[0];
    const config = program === 'git' && command === 'config' ? parsed.writes : [];
    // An option the spec doesn't know may name a file the program reads (`git blame --contents=.env`), and so may a
    // config value git is given (`git -c blame.ignoreRevsFile=.env blame`).
    const unknownValues = parsed.unknownOptions.flatMap((name) => parsed.options[name] ?? []).filter((value) => value !== true);
    const configValues =
      program === 'git'
        ? [
            ...(parsed.options['-c'] ?? []).flatMap((value): Arg[] =>
              value !== true && value.kind === 'static' ? [{ kind: 'static', value: value.value.slice(value.value.indexOf('=') + 1) }] : [],
            ),
            // `--config-env`'s value, from a variable.
            ...parsed.configs.filter((config) => config.kind === 'dynamic'),
          ]
        : [];
    if ([...unknownValues, ...configValues].some((arg) => secret(arg, program !== 'git'))) return true;
    // Unless a long option the spec doesn't know may take one as the file it reads (`git add --pathspec-from-file .env`).
    if (program === 'git' && /^(add|check-attr|check-ignore|ls-files|restore|rm|status)$/.test(command ?? '')) {
      const takes = parsed.unknownOptions.some((name) => name.startsWith('--') && parsed.options[name]?.includes(true));
      // What `git add` names is in the index after it, where `git diff --cached` prints it, ignored or not.
      return [...parsed.reads, ...(takes || command === 'add' ? parsed.positionals : [])].some((arg) => secret(arg, false));
    }
    // cp reads its sources, not where it copies them to (`cp .env.example .env`), even where it writes them too (`-a`).
    const same = (arg: Arg) => (other: Arg) => other.kind === 'static' && arg.kind === 'static' && other.value === arg.value;
    const copied = (arg: Arg) => program === 'cp' && parsed.writes.some(same(arg)) && !parsed.reads.some(same(arg));
    // A directory that holds credentials (`~/.ssh`, `~/.config`) is read whole by a program that reads it recursively:
    // as written, resolved or where it really is. Where the working directory isn't known, `.` may be HOME.
    const directory = (arg: Arg) => {
      // A directory by a pattern, or by a loop's variable over several words: any of them it may name.
      if (arg.kind === 'dynamic' && arg.reason === 'glob' && arg.pattern !== undefined && recursiveRead(program, parsed)) {
        return [arg.pattern, ...arg.pattern.split(/[ \t\n]+/)].some((each) => {
          const resolved = resolvePath(call.cwd, each, call.home);
          return (
            secretDirectories(each, call.dots).length > 0 ||
            [each, resolved].some((path) => path !== undefined && (secretDirectory(path) || holdsHome(path, call.cwd, call.home)))
          );
        });
      }
      if (arg.kind !== 'static') return false;
      if (call.cwd === undefined && /^\.{1,2}(\/\.{0,2})*\/?$/.test(arg.value)) return true;
      const resolved = resolvePath(call.cwd, arg.value, call.home);
      const real = resolved && realpaths?.[resolved];
      return [arg.value, resolved, real].some(
        (path) => typeof path === 'string' && (secretDirectory(path) || holdsHome(path, call.cwd, call.home)),
      );
    };
    // binutils reads `@file` for more arguments, and prints a word of it that names no file.
    const responses = program === 'strings' ? parsed.positionals.flatMap((arg) => responseFile(arg)) : [];
    return [...parsed.reads, ...parsed.positionals, ...config, ...responses].some(
      (arg) => !copied(arg) && (secret(arg, program !== 'git') || directory(arg)),
    );
  }

  finding(ctx: Context, kind: FindingKind, message: string, span: [number, number]): void {
    if (ctx.silent) return;
    const at = ctx.outer ?? span;
    if (this.analysis.findings.some((f) => f.kind === kind && f.message === message && f.span[0] === at[0])) return;
    this.analysis.findings.push({ kind, message, span: at });
  }

  /** A span in the top-level source: the node's own, or the outer word's for code parsed from a string. */
  span(ctx: Context, pos: number, end: number): [number, number] {
    return ctx.outer ?? [pos, end];
  }
}

/** `program subcommand --options <arg>…`: an invocation with its values left out. */
/**
 * What a dry run stands for: the real command, as text and shape, with its effects. What the invocation adds beside its
 * spec (a redirection's write, `exec:file`, a secret it reads) the real one has too.
 */
function rehearsal(argv: Arg[], program: string | null, dryRun: NonNullable<Parsed['dryRun']>, beside: Effect[]): Invocation['dryRun'] {
  const real = dryRun.parsed;
  return {
    text: [argv[0]!, ...dryRun.args].map(quoted).join(' '),
    shape: shape({ program, subcommands: real.subcommands, options: real.options, positionals: real.positionals }),
    effects: [...new Set([...real.effects, ...beside])],
  };
}

/** A word as the shell would read it back. */
function quoted(arg: Arg): string {
  if (arg.kind === 'dynamic') return arg.text;
  return /^[\w@%+=:,./~-]+$/.test(arg.value) ? arg.value : `'${arg.value.replaceAll("'", String.raw`'\''`)}'`;
}

/** Options of grep that print no line: only whether, how many, or which files matched. */
const grepQuiet = /^--(quiet|silent|count|files-with-matches|files-without-match)$/;

/**
 * Whether grep, sed, awk or jq may print a line (or a value) it reads unchanged, by its words, each `undefined` when
 * only known at run time: grep's matching lines, sed's lines its script leaves alone, awk's `$0` or a pattern with no
 * action, jq's input. `undefined` for another program.
 */
function passesLines(name: string, words: (string | undefined)[]): boolean | undefined {
  if (words.includes(undefined)) return /^(e|f)?grep$|^sed$|^[gmn]?awk$|^jq$/.test(name) ? true : undefined;
  const given = words as string[];
  const end = given.indexOf('--');
  const options = end === -1 ? given : given.slice(0, end);
  if (/^(e|f)?grep$/.test(name)) {
    const quiet = options.some((word) => {
      if (grepQuiet.test(word)) return true;
      if (!/^-[^-]/.test(word)) return false;
      // A cluster's letters, up to the first that takes a value (`-e PATTERN`, `-m NUM`).
      const letters = /^[^efmABCdDX]*/.exec(word.slice(1))![0];
      return /[qclL]/.test(letters);
    });
    return !quiet;
  }
  if (name === 'sed') {
    if (options.some((word) => /^(-[^-]*f|--file)/.test(word))) return true;
    const scripts = options.flatMap((word, i) =>
      /^(-e|--expression)$/.test(word)
        ? [given[i + 1] ?? '']
        : /^(-[^-]*e|--expression=)/.test(word)
          ? [word.replace(/^(-[^-]*?e|--expression=)/, '')]
          : [],
    );
    const script = scripts.length > 0 ? scripts.join('\n') : (given.find((word) => !word.startsWith('-')) ?? '');
    const quiet = options.some((word) => /^(-[^-]*n|--quiet|--silent)$/.test(word)) || script.startsWith('#n\n');
    const inPlace = options.some((word) => /^(-[^-]*i|--in-place)/.test(word));
    // `p`, `P`, `l`, `w` and `W` print or write a line; `r`, `R` and `e` read one in or run it. Looked for outside
    // `s` and `y` commands' text and addresses' regular expressions, but in an `s` command's flags.
    const commands = script.replace(/([sy])(.)((?:\\.|(?!\2).)*)\2((?:\\.|(?!\2).)*)\2/g, '$1').replace(/\\?\/(?:\\.|[^/])*\//g, '');
    const prints = /[pPlwWrRe]/.test(commands);
    return prints || (!quiet && !inPlace);
  }
  if (/^[gmn]?awk$/.test(name)) {
    if (options.some((word) => /^(-[^-]*f|--file|-[^-]*[eiE]|--source|--include|--exec)/.test(word))) return true;
    let program: string | undefined;
    for (let i = 0; i < given.length; i++) {
      const word = given[i]!;
      if (i > end && end !== -1) {
        program = word;
        break;
      }
      if (/^-[Fv]$|^--(field-separator|assign)$/.test(word)) {
        i++;
      } else if (!word.startsWith('-') || word === '-') {
        program = word;
        break;
      }
    }
    return program === undefined || awkPassesLines(program);
  }
  if (name === 'jq') {
    if (options.some((word) => /^(--from-file|-[^-]*f)/.test(word))) return true;
    const takes: Record<string, number> = { '--arg': 2, '--argjson': 2, '--slurpfile': 2, '--rawfile': 2, '--indent': 1, '-L': 1 };
    let filter: string | undefined;
    for (let i = 0; i < given.length; i++) {
      const word = given[i]!;
      if (takes[word] !== undefined) {
        i += takes[word];
      } else if (!word.startsWith('-') || i > end) {
        filter = word;
        break;
      }
    }
    // A filter with no path, variable or input in it (`length`, `keys`) prints none of its input's values.
    return (
      filter === undefined || /[.$]|\binputs?\b|\benv\b|\bgetpath\b|\bfirst\b|\blast\b|\bto_entries\b|\btostring\b|\btojson\b/.test(filter)
    );
  }
  return undefined;
}

/** Whether an awk program may print `$0`: it names it, prints with no arguments, or has a pattern with no action. */
function awkPassesLines(program: string): boolean {
  // Any field may be the whole line: one with no separator in it (`$1` of `TOKEN=…`).
  if (program.includes('$')) return true;
  if (/\bprint\s*($|[;}>|\n])/.test(program)) return true;
  // A rule with no action prints the line: text at the top level that no `{…}` follows.
  let depth = 0;
  let pattern = '';
  for (let i = 0; i <= program.length; i++) {
    const c = program[i];
    if (c === '"' || c === '/') {
      const close = program.indexOf(c, i + 1);
      if (close === -1) return true;
      if (depth === 0) pattern += program.slice(i, close + 1);
      i = close;
      continue;
    }
    if (c === '{') {
      if (depth === 0) pattern = '';
      depth++;
      continue;
    }
    if (c === '}') {
      depth--;
      continue;
    }
    if (depth > 0) continue;
    if (c === undefined || c === '\n' || c === ';') {
      const rule = pattern.trim();
      if (rule !== '' && !/^(BEGIN|END|BEGINFILE|ENDFILE|function\b.*|@\w+.*)$/.test(rule)) return true;
      pattern = '';
      continue;
    }
    pattern += c;
  }
  return false;
}

/** Whether it copies what it reads to its output unchanged, by its spec (`cat`), or prints the environment. */
function copies(program: string | null, argv: Arg[], parsed: Parsed): boolean {
  if (parsed.effects.has('secrets:print')) return true;
  if (printsEnvironment(program, argv, parsed.nested.length > 0)) return true;
  const lines =
    program === null
      ? undefined
      : passesLines(
          program,
          argv.slice(1).map((arg) => (arg.kind === 'static' ? arg.value : undefined)),
        );
  if (lines !== undefined) return lines;
  // A copy onto the script's output or the terminal (`cp .env /dev/stdout`); git printing a file, at a revision or as a
  // diff (`git show HEAD:.env`).
  const device = (arg: Arg) => arg.kind === 'static' && outputDevice(arg.value) !== undefined;
  if ((program === 'cp' || program === 'install') && parsed.writes.some(device)) return true;
  if (program === 'git' && /^(show|cat-file|diff)$/.test(parsed.subcommands[0] ?? '') && !parsed.options['--output']) return true;
  if (program === null || !specFor(program)?.copies) return false;
  // `printf -v name` assigns what it formats rather than printing it; `dd of=` and `sort -o` write it to a file.
  if (program === 'printf' && parsed.options['-v'] !== undefined) return false;
  return !((program === 'dd' && parsed.writes.length > 0) || (program === 'sort' && parsed.options['--output']));
}

function shape(invocation: Pick<Invocation, 'program' | 'subcommands' | 'options' | 'positionals'>): string {
  const options = Object.entries(invocation.options)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, values]) => (values.some((value) => value !== true) ? `${name}=<v>` : name));
  const positionals = invocation.positionals.map((arg) => (arg.kind === 'static' ? '<arg>' : '<dynamic>'));
  return [invocation.program ?? '<dynamic>', ...invocation.subcommands, ...options, ...positionals].join(' ');
}

/** Whether an object in the JSON `text` (which parses) gives a key more than once. */
function repeatsKey(text: string): boolean {
  const objects: (Set<string> | undefined)[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '{') {
      objects.push(new Set());
    } else if (c === '[') {
      objects.push(undefined);
    } else if (c === '}' || c === ']') {
      objects.pop();
    } else if (c === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      const colon = /\s*:/y;
      colon.lastIndex = end + 1;
      const keys = objects.at(-1);
      if (keys && colon.test(text)) {
        const key = String(JSON.parse(text.slice(i, end + 1)));
        if (keys.has(key)) return true;
        keys.add(key);
      }
      i = end;
    }
  }
  return false;
}

/** What a `.git` file names: all after `gitdir: `, less the line ends at the end, as git reads it. */
function gitfile(text: string | undefined): string | undefined {
  return text?.startsWith('gitdir: ') ? text.slice('gitdir: '.length).replace(/[\r\n]+$/, '') : undefined;
}

/**
 * Git config as git's own parser reads it: a key may follow its section's header on the line, `;` and `#` start a
 * comment outside double quotes, single quotes are text, a backslash at a line's end goes on to the next, and the
 * spaces around a value aren't part of it. `bad` when git would refuse the file, or this may read it otherwise.
 */
/**
 * The options a repository's own config gives `git push`, `fetch` and `pull`, which its command line doesn't show: a
 * mirror (`remote.<name>.mirror`) or a `+` or `:` push refspec, and pruning (`fetch.prune`, `remote.<name>.prune`) or a
 * `+` refspec into local branches or tags, which deletes or moves them as `--force` does. Of the remote the command
 * names, else of every remote.
 */
function remoteConfigOptions(entries: readonly { key: string; value: string }[], parsed: Parsed): string[] {
  const command = parsed.subcommands[0];
  if (command !== 'push' && command !== 'fetch' && command !== 'pull') return [];
  const truthy = (value: string) => !/^(false|no|off|0)?$/i.test(value);
  const remotes = new Set(entries.flatMap((entry) => /^remote\.(.+)\.[^.]+$/.exec(entry.key)?.[1] ?? []));
  // The remotes it goes to (every word with `--multiple`), when the config has each; else any.
  const multiple = parsed.options['--multiple'] !== undefined;
  const words = multiple ? parsed.positionals : parsed.positionals.slice(0, 1);
  const named = words.map((arg) => (arg.kind === 'static' ? arg.value.toLowerCase() : undefined));
  const known = named.length > 0 && named.every((name) => name !== undefined && remotes.has(name));
  const options: string[] = [];
  const refspecs = multiple ? [] : parsed.positionals.slice(1).flatMap((arg) => (arg.kind === 'static' ? [arg.value] : []));
  // `--prune` on the command line prunes by the config's refspecs too.
  let prune = parsed.options['--prune'] !== undefined;
  for (const { key, value } of entries) {
    if (key === 'fetch.prune') prune ||= truthy(value);
    if (key === 'fetch.prunetags' && truthy(value)) options.push('--prune-tags');
    const own = /^remote\.(.+)\.([^.]+)$/.exec(key);
    if (!own || (known && !named.includes(own[1]))) continue;
    const name = own[2]!;
    if (command === 'push') {
      if (name === 'mirror' && truthy(value)) options.push('--mirror');
      if (name === 'push' && value.startsWith('+')) options.push('--force');
      if (name === 'push' && value.startsWith(':')) options.push('--delete');
    } else {
      if (name === 'prune') prune ||= truthy(value);
      if (name === 'prunetags' && truthy(value)) options.push('--prune-tags');
      if (name === 'fetch') refspecs.push(value);
    }
  }
  if (command === 'push') return options;
  for (const refspec of refspecs) {
    const destination = refspec.split(':')[1];
    if (destination === undefined || destination.startsWith('refs/remotes/')) continue;
    if (prune || refspec.startsWith('+')) options.push('--force');
  }
  return options;
}

function parseGitConfig(text: string): { entries: { key: string; value: string }[]; bad: boolean } {
  const entries: { key: string; value: string }[] = [];
  let section = '';
  let i = text.startsWith('﻿') ? 1 : 0;
  const bad = () => ({ entries, bad: true });
  const blank = (c: string | undefined) => c === ' ' || c === '\t' || c === '\r' || c === '\v' || c === '\f';
  while (i < text.length) {
    const c = text[i]!;
    if (c === '\n' || blank(c)) {
      i++;
      continue;
    }
    if (c === '#' || c === ';') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (c === '[') {
      const header = /^\[([A-Za-z0-9.-]+)(?:[ \t]+"((?:\\[^\n]|[^"\\\n])*)")?\]/.exec(text.slice(i));
      if (!header) return bad();
      section = header[1]!.toLowerCase();
      if (header[2] !== undefined) section += `.${header[2].replace(/\\(.)/g, '$1').toLowerCase()}`;
      i += header[0].length;
      continue;
    }
    const name = /^[A-Za-z][A-Za-z0-9-]*/.exec(text.slice(i))?.[0];
    if (!name || !section) return bad();
    i += name.length;
    while (blank(text[i])) i++;
    const key = `${section}.${name.toLowerCase()}`;
    if (i >= text.length || text[i] === '\n') {
      entries.push({ key, value: 'true' });
      continue;
    }
    if (text[i] !== '=') return bad();
    i++;
    let value = '';
    let spaces = '';
    let quoted = false;
    for (; i < text.length; i++) {
      const v = text[i]!;
      if (v === '\n') {
        if (quoted) return bad();
        break;
      }
      if (!quoted && (v === ';' || v === '#')) {
        while (i < text.length && text[i] !== '\n') i++;
        break;
      }
      if (!quoted && blank(v)) {
        if (value !== '') spaces += ' ';
        continue;
      }
      value += spaces;
      spaces = '';
      if (v === '"') {
        quoted = !quoted;
        continue;
      }
      if (v !== '\\') {
        value += v;
        continue;
      }
      const next = text[++i];
      if (next === '\r' && text[i + 1] === '\n') i++;
      if (next === '\n' || next === '\r') continue;
      const escaped = next === undefined ? undefined : { n: '\n', t: '\t', b: '\b', '"': '"', '\\': '\\' }[next];
      if (escaped === undefined) return bad();
      value += escaped;
    }
    if (quoted) return bad();
    // git keeps a value up to a NUL.
    entries.push({ key, value: value.split('\0')[0]! });
  }
  return { entries, bad: false };
}

/**
 * unbash ends a word at a process substitution (`x=<(f) rm`, `a<(f)b`, `<<< <(f)b`), where Bash keeps one word going:
 * rejoins the words, assignments and redirection targets that touch, then finds the command word again.
 */
function rejoined(command: Command): Command {
  const items = [...command.prefix, ...(command.name ? [command.name] : []), ...command.suffix];
  const joined: typeof items = [];
  for (const item of items) {
    const previous = joined.at(-1);
    const tail = previous?.type === 'Assignment' ? previous.value : previous;
    const next = item.type === 'Assignment' ? asWord(item) : item.type === 'Word' ? item : undefined;
    if (next && previous?.end === item.pos && (previous.type === 'Redirect' || previous.type === 'HereString') && previous.target) {
      // Field by field, as below.
      const { pos, descriptor } = previous;
      const target = touching(previous.target, next);
      joined[joined.length - 1] =
        previous.type === 'Redirect'
          ? { type: 'Redirect', pos, end: next.end, operator: previous.operator, descriptor, target }
          : { type: 'HereString', pos, end: next.end, operator: '<<<', descriptor, target };
      continue;
    }
    if (!previous || tail?.type !== 'Word' || !next || previous.end !== item.pos) {
      joined.push(item);
      continue;
    }
    const value = touching(tail, next);
    // Field by field: unbash's nodes keep `name`, `append` and `index` in getters, which a spread drops.
    joined[joined.length - 1] =
      previous.type === 'Assignment'
        ? {
            type: 'Assignment',
            pos: previous.pos,
            end: next.end,
            text: previous.text + next.text,
            name: previous.name,
            append: previous.append,
            index: previous.index,
            value,
          }
        : value;
  }
  if (joined.length === items.length) return command;
  const prefix: Command['prefix'][number][] = [];
  let name: Word | undefined;
  let at = 0;
  for (; at < joined.length; at++) {
    const item = joined[at]!;
    const assignment = item.type === 'Word' ? asAssignment(item) : item;
    if (assignment) {
      prefix.push(assignment);
    } else if (item.type === 'Word') {
      name = item;
      break;
    }
  }
  const suffix = joined.slice(at + 1);
  return {
    ...command,
    name,
    prefix,
    suffix,
    args: suffix.filter((item) => item.type === 'Word' || item.type === 'Assignment'),
    redirects: [...prefix, ...suffix].filter((item): item is Redirection => item.type !== 'Word' && item.type !== 'Assignment'),
  };
}

/** Two words that touch, as the one word Bash reads. */
function touching(first: Word, second: Word): Word {
  return {
    type: 'Word',
    text: first.text + second.text,
    value: first.value + second.value,
    pos: first.pos,
    end: second.end,
    parts: [...wordParts(first), ...wordParts(second)],
  };
}

function wordParts(word: Word): WordPart[] {
  return word.parts ? [...word.parts] : [{ type: 'Literal', pos: word.pos, end: word.end, text: word.text, value: word.value }];
}

/** An assignment as the word it was written as. */
function asWord(assignment: Assignment): Word | undefined {
  if (assignment.value.type !== 'Word' || assignment.index) return undefined;
  const head = `${assignment.name}${assignment.append ? '+=' : '='}`;
  const name: Word = { type: 'Word', text: head, value: head, pos: assignment.pos, end: assignment.value.pos };
  const { value } = assignment;
  return {
    ...value,
    text: assignment.text,
    value: head + value.value,
    pos: assignment.pos,
    parts: [...wordParts(name), ...wordParts(value)],
  };
}

/** A word in assignment position that Bash reads as one: `name=` or `name+=` unquoted at its start. */
function asAssignment(word: Word): Assignment | undefined {
  const [first, ...rest] = wordParts(word);
  if (first?.type !== 'Literal') return undefined;
  const match = /^([A-Za-z_]\w*)(\+?)=/.exec(first.text);
  if (!match) return undefined;
  const cut = match[0].length;
  const head: WordPart[] =
    first.text.length > cut ? [{ ...first, text: first.text.slice(cut), value: first.value.slice(cut), pos: first.pos + cut }] : [];
  const value: Word = {
    type: 'Word',
    text: word.text.slice(cut),
    value: word.value.slice(cut),
    pos: word.pos + cut,
    end: word.end,
    parts: [...head, ...rest],
  };
  return {
    type: 'Assignment',
    pos: word.pos,
    end: word.end,
    text: word.text,
    name: match[1]!,
    append: match[2] === '+',
    index: undefined,
    value,
  };
}

function argument(item: Command['suffix'][number], lookup: Lookup): Arg[] {
  // Outside POSIX mode Bash expands a tilde after the `=` or a `:` of a word shaped like an assignment, even a plain
  // argument (`echo a=~/x`, `declare x=a:~/b`): where HOME may be only known at run time.
  if ((item.type === 'Word' || item.type === 'Assignment') && assignedTilde.test(item.text))
    return [dynamicArg(item.text, 'variable', false, item.text.slice(0, item.text.indexOf('=') + 1))];
  if (item.type === 'Word') return resolveWord(item, lookup);
  if (item.type !== 'Assignment') return [];
  // As an argument (`alias`, `declare`), Bash expands its braces: `declare v=a{b,c}` declares v twice.
  const braces =
    item.value.type === 'Word' && (item.value.parts?.some((part) => part.type === 'BraceExpansion') || expandsBraces(item.value.text));
  const word = braces ? asWord(item) : undefined;
  if (word) return resolveWord(word, lookup);
  const value = assignmentValue(item, lookup);
  const prefix = `${item.name}${item.append ? '+=' : '='}`;
  return [value.kind === 'static' ? { kind: 'static', value: prefix + value.value } : dynamicArg(item.text, 'variable', false, prefix)];
}

/**
 * A word shaped like an assignment with a tilde after its `=` or a `:` (`a=~/x`, `PATH=a:~/bin`), whatever comes
 * between: `a='q':~` and `a="$v":~` expand theirs too.
 */
const assignedTilde = /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=(.*:)?~/s;

function assignmentValue(assignment: Assignment, lookup: Lookup): Value {
  if (assignment.value.type === 'ArrayValue' || assignment.append || assignment.index) return { kind: 'dynamic' };
  return resolveValue(assignment.value, lookup);
}

/**
 * What Bash stores for `value`, written as `raw`: an unquoted `~`, `~+` or `~-` at its start (or, in an assignment,
 * after a `:`) is expanded as it's assigned, to HOME, the working directory or OLDPWD as they are then, not when the
 * variable is used. A quoted one (`~"+"`, `~+"/x"`) is kept as it is; one written another way is only known at run time.
 */
function tildeExpanded(value: Value, raw: string | undefined, state: State, assignment: boolean): Value {
  if (value.kind !== 'static') return value;
  if (assignment && raw?.includes(':~')) return { kind: 'dynamic' };
  const prefix = (assignment ? /^~[^/:]*/ : /^~[^/]*/).exec(value.value)?.[0];
  if (prefix === undefined) return value;
  if (raw === undefined) return { kind: 'dynamic' };
  const next = raw[prefix.length];
  if (!raw.startsWith(prefix) || (next !== undefined && next !== '/' && !(assignment && next === ':'))) return value;
  const base = prefix === '~' ? homeOf(state) : prefix === '~+' ? state.cwd : undefined;
  return base?.startsWith('/') ? { kind: 'static', value: base + value.value.slice(prefix.length) } : { kind: 'dynamic' };
}

/** Whether a redirection to `path` (or, `partial`, to a path that starts so) may be Bash's `/dev/tcp` or `/dev/udp`. */
function socket(path: string, partial: boolean): boolean {
  const normal = path.replace(/\/+/g, '/');
  if (/^\/dev\/(tcp|udp)\//.test(normal)) return true;
  return partial && ['/dev/tcp/', '/dev/udp/'].some((socket) => socket.startsWith(normal));
}

/** Whether a command's word is `name`, as written. */
function argv0Is(command: Command, name: string): boolean {
  return command.name?.text === name;
}

/** Each redirection's descriptor, and the one it takes (`0` for `<`, `1` for `>`). */
function descriptorOf(redirect: Extract<Redirection, { type: 'Redirect' }>): number | undefined {
  const descriptor = redirect.descriptor;
  if (descriptor && descriptor.type !== 'FileDescriptor') return undefined;
  return descriptor?.value ?? (redirect.operator.startsWith('<') ? 0 : 1);
}

/**
 * What the descriptors `exec` opens read, in `inputs`: a file opened for reading (`3< .env`, `3<> .env`), a copy of one
 * (`4<&3`), or nothing once closed or opened for writing. A descriptor named by a variable (`{fd}<`) is left to the
 * `<&$fd` that reads it, whose target is only known at run time.
 */
function opened(redirects: readonly Redirection[], lookup: Lookup, inputs: Map<number, Arg[]>): void {
  for (const redirect of redirects) {
    if (redirect.type !== 'Redirect') continue;
    const fd = descriptorOf(redirect);
    if (fd === undefined) continue;
    const target = redirect.target;
    const targets = target ? resolveWord(target, lookup) : [];
    if (redirect.operator === '<' || redirect.operator === '<>') {
      inputs.set(fd, targets);
      continue;
    }
    if (redirect.operator === '<&' || redirect.operator === '>&') {
      const from =
        targets.length === 1 && targets[0]!.kind === 'static' && /^\d+$/.test(targets[0]!.value) ? Number(targets[0]!.value) : undefined;
      const copied = from === undefined ? undefined : inputs.get(from);
      if (copied) inputs.set(fd, copied);
      else if (from === undefined && targets.some((arg) => arg.kind === 'dynamic')) inputs.set(fd, targets);
      else inputs.delete(fd);
      continue;
    }
    inputs.delete(fd);
  }
}

/**
 * The files a command reads through descriptors the shell opened before (`exec 3< .env; cat <&3`): one its
 * redirections copy (`<&3`), and its standard input when it inherits one opened on a file (`exec < .env; cat`).
 */
function inherited(redirects: readonly Redirection[], inputs: Map<number, Arg[]>): Arg[] {
  const reads: Arg[] = [];
  let stdin = true;
  for (const redirect of redirects) {
    if (redirect.type !== 'Redirect') continue;
    const fd = descriptorOf(redirect);
    if (fd === 0 && redirect.operator !== '<&') stdin = false;
    if (redirect.operator !== '<&' && redirect.operator !== '>&') continue;
    const value = redirect.target && !/[$`]/.test(redirect.target.text) ? redirect.target.value : undefined;
    if (value !== undefined && /^\d+$/.test(value)) reads.push(...(inputs.get(Number(value)) ?? []));
    if (fd === 0) stdin = false;
  }
  if (stdin) reads.push(...(inputs.get(0) ?? []));
  return reads;
}

/** The files redirections read and write, devices left out. A redirection to an fd (`2>&1`) names no file. */
function redirections(list: readonly Redirection[], lookup: Lookup, outputsRead = false): { reads: Arg[]; writes: Arg[] } {
  const reads: Arg[] = [];
  const writes: Arg[] = [];
  for (const redirection of list) {
    if (redirection.type !== 'Redirect' || !redirection.target) continue;
    const operator = redirection.operator;
    const writing = operator !== '<' && operator !== '<&';
    const resolved = resolveWord(redirection.target, lookup);
    // Linux opens `/dev/stdin` and `/dev/fd/N` again as the file that descriptor is on, which may be one opened for
    // reading (`{ … >>/dev/stdin; } < .git/config`): a write there is to a file only known at run time. So are
    // `/dev/stdout` and `/dev/stderr` when the script may open those for reading.
    if (writing && resolved.some((arg) => arg.kind === 'static' && reopens(arg.value, outputsRead)))
      writes.push(dynamicArg('…', 'placeholder', false, ''));
    const targets = resolved.filter((arg) => arg.kind === 'dynamic' || !devices.test(arg.value.replace(/\/+/g, '/')));
    if ((operator === '>&' || operator === '<&') && targets.every((arg) => arg.kind === 'static' && /^(\d+-?|-)$/.test(arg.value)))
      continue;
    if (operator === '<' || operator === '<&' || operator === '<>') reads.push(...targets);
    if (operator !== '<' && operator !== '<&') writes.push(...targets);
  }
  return { reads, writes };
}

/**
 * Variables Bash sets itself as the script runs (or keeps on assignment, as `BASH_ALIASES` keeps the alias table):
 * what was last assigned to one isn't what it holds. Those that are always a number are marked so.
 */
const computed = new Map<string, Value>([
  ...'RANDOM SRANDOM SECONDS EPOCHSECONDS LINENO BASHPID BASH_SUBSHELL HISTCMD PPID UID EUID GROUPS BASH_ARGC BASH_LINENO'
    .split(' ')
    .map((name): [string, Value] => [name, { kind: 'dynamic', numeric: true }]),
  ...'_ BASH_MONOSECONDS BASH_ALIASES BASH_CMDS BASH_ARGV BASH_ARGV0 BASH_COMMAND BASH_EXECUTION_STRING BASH_REMATCH BASH_SOURCE BASH_TRAPSIG BASH_VERSINFO BASHOPTS SHELLOPTS COLUMNS LINES COPROC DIRSTACK EPOCHREALTIME FUNCNAME OLDPWD OPTARG OPTIND PIPESTATUS PWD'
    .split(' ')
    .map((name): [string, Value] => [name, { kind: 'dynamic' }]),
]);
/** Variables Bash starts with the integer attribute: what's assigned to one is evaluated as arithmetic. */
const startingIntegers = ['RANDOM', 'SRANDOM', 'OPTIND', 'HISTCMD', 'BASHPID'];
/**
 * SECONDS has the attribute too, and takes text as it is only until a builtin has named it: after `export SECONDS`,
 * `declare SECONDS` or `SECONDS=1 true`, what it's assigned is evaluated.
 */
const startingMaybeIntegers = ['SECONDS'];

/**
 * Whether `flock -c` and `script -c` run their code with a system sh: they take `$SHELL` from the environment they're
 * given, else `/bin/sh`. Bash sets an unset SHELL as it starts, but doesn't export it.
 */
function systemShell(state: State): boolean {
  if (!state.exported.has('SHELL') && !state.maybeExported.has('SHELL')) return true;
  const value = lookupIn(state)('SHELL');
  return value?.kind === 'static' && /^\/(?:usr\/)?bin\/(?:sh|bash|dash)$/.test(value.value);
}

/** Whether Bash computes `name` as a number each time it's read, while it's the special variable it starts as. */
function computedNumber(name: string): boolean {
  const value = computed.get(name);
  return value?.kind === 'dynamic' && value.numeric === true;
}

function lookupIn(state: State): Lookup {
  return (name) => computed.get(name) ?? state.frozen.get(name) ?? state.vars.get(name);
}

/**
 * Variables Bash gives a value as it starts when the environment has none (`TERM` is `dumb`, `HOSTTYPE` the machine's):
 * one the script never assigned isn't unset.
 */
const startupDefaults = new Map<string, Value>(
  'BASH BASH_LOADABLES_PATH BASH_VERSION COMP_WORDBREAKS HOSTNAME HOSTTYPE IFS MACHTYPE OSTYPE PATH PS4 SHELL TERM'
    .split(' ')
    .map((name): [string, Value] => [name, { kind: 'dynamic' }])
    .concat([
      ['SHLVL', { kind: 'dynamic', numeric: true }],
      ['OPTERR', { kind: 'dynamic', numeric: true }],
    ]),
);

/**
 * A variable as arithmetic reads it, whose value it evaluates in turn: `_`, `BASH_REMATCH` and the variables Bash starts
 * with hold what the script can't see (`: 'a[$(ls)]'; (( _ ))` runs `ls`).
 */
function arithmeticLookup(state: State, name: string): Value | undefined {
  // An integer's value was evaluated as it was assigned: `OPTIND` after `getopts`.
  if (state.integers.has(name) && !state.maybeIntegers.has(name)) return { kind: 'dynamic', numeric: true };
  return lookupIn(state)(name) ?? startupDefaults.get(name);
}

/** An alias Bash is reading the text of, and where that text is in the source being parsed. */
/** What Bash read for an alias: see `readAlias`. `past`: it still looks a word up past the command's end. */
interface AliasRead {
  text: string;
  rest: number;
  expanding: Expanding[];
  values: string[];
  past: boolean;
}

interface Expanding {
  name: string;
  start: number;
  end: number;
}

/** The rest of the line from `pos`, which Bash reads on into from an alias's text. */
function lineAfter(ctx: Context, pos: number): string {
  const rest = ctx.source.slice(pos);
  const end = rest.indexOf('\n');
  return end === -1 ? rest + (ctx.after ?? '') : rest.slice(0, end);
}

/** The aliases whose text a word starting at `pos` is in. */
function active(ctx: Context, pos: number): string[] {
  return ctx.expanding.filter((alias) => alias.start <= pos && pos < alias.end).map((alias) => alias.name);
}

/**
 * Where the word Bash reads from `start` of `text` ends, and whether a quote or escape in it keeps Bash from looking it
 * up as an alias. `undefined` for one the analysis doesn't read as Bash does: a quote or substitution left open, or a
 * parenthesis in it (an array, a pattern).
 */
function scanWord(text: string, start: number): { end: number; quoted: boolean } | undefined {
  let quoted = false;
  let i = start;
  if (/^[<>]\(/.test(text.slice(i, i + 2))) {
    const end = closing(text, i + 2, ')');
    if (end === undefined) return undefined;
    i = end;
  }
  while (i < text.length) {
    const c = text[i]!;
    if (' \t\n;&|<>)'.includes(c)) break;
    let end: number | undefined = i + 1;
    if (c === '(') return undefined;
    if (c === '\\') {
      if (i + 1 === text.length) return undefined;
      quoted ||= text[i + 1] !== '\n';
      end = i + 2;
    } else if (c === "'" || c === '"' || c === '`') {
      quoted ||= c !== '`';
      end = closing(text, i + 1, c);
    } else if (c === '$' && text[i + 1] === "'") {
      quoted = true;
      end = closing(text, i + 2, "$'");
    } else if (c === '$' && (text[i + 1] === '"' || text[i + 1] === '(' || text[i + 1] === '{')) {
      quoted ||= text[i + 1] === '"';
      end = closing(text, i + 2, text[i + 1] === '"' ? '"' : text[i + 1] === '(' ? ')' : '}');
    }
    if (end === undefined) return undefined;
    i = end;
  }
  return { end: i, quoted };
}

/** Where what opened before `i` closes with `close` in `text`, past what's nested in it: just after its closer. */
function closing(text: string, i: number, close: string): number | undefined {
  while (i < text.length) {
    const c = text[i]!;
    if (close === "'") {
      if (c === "'") return i + 1;
      i++;
      continue;
    }
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (close === "$'" || close === '`') {
      if (c === close.at(-1)) return i + 1;
      i++;
      continue;
    }
    if (c === close) return i + 1;
    let end: number | undefined = i + 1;
    if (c === '$' && (text[i + 1] === '(' || text[i + 1] === '{')) end = closing(text, i + 2, text[i + 1] === '(' ? ')' : '}');
    else if (c === '`') end = closing(text, i + 1, '`');
    else if (close !== '"' && (c === "'" || c === '"')) end = closing(text, i + 1, c);
    else if (close === ')' && c === '(') end = closing(text, i + 1, ')');
    if (end === undefined) return undefined;
    i = end;
  }
  return undefined;
}

/** A word as an alias would name it: braces and all, as it's written. */
function aliasName(word: Word): string {
  return word.text.replaceAll('\\\n', '');
}

/** A word aliases may replace: no quotes, escapes or expansions, though braces may be in it. */
function aliasable(word: Word): boolean {
  return plain(word) || !/['"\\$`]/.test(word.text);
}

/** Whether a command's prefix has an assignment before a redirection, after which Bash expands no alias. */
function assignedThenRedirected(command: Command): boolean {
  const first = command.prefix.findIndex((item) => item.type === 'Assignment');
  return first !== -1 && command.prefix.slice(first + 1).some((item) => item.type !== 'Assignment');
}

/** A word with no quotes or expansions, which aliases may replace. */
function plain(word: Word): boolean {
  // A line continuation is gone before Bash reads the word: `c\` and a newline is `c`.
  return !word.parts && word.text.replaceAll('\\\n', '') === word.value;
}

/** The aliases a line starting now is parsed with; `late` for text Bash parses as it expands it (see `Context`). */
function snapshot(state: State, late = false): Aliases {
  const expand = !late || state.posix === false ? state.expandAliases : state.posix || state.expandAliases === false ? false : undefined;
  return { table: new Map(state.aliases), unknown: state.aliasesUnknown, expand };
}

function sorted<V>(map: Map<string, V>): [string, V][] {
  return [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function aliasesKey(table: Map<string, Alias>): unknown[] {
  return sorted(table).map(([name, alias]) => [name, alias.value ?? null, alias.maybe]);
}

const sameAlias = (a: Alias, b: Alias) => a.value === b.value && a.maybe === b.maybe;

function sameAliases(a: Aliases, b: Aliases): boolean {
  return a.unknown === b.unknown && a.expand === b.expand && sameMap(a.table, b.table, sameAlias);
}

function sameMap<K, V>(a: Map<K, V>, b: Map<K, V>, same: (x: V, y: V) => boolean = (x, y) => x === y): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (!b.has(key) || !same(value, b.get(key)!)) return false;
  return true;
}

function sameSet<T>(a: Set<T>, b: Set<T>): boolean {
  return a.size === b.size && [...a].every((item) => b.has(item));
}

/** Whether two values of a variable are the same, `undefined` being never assigned. */
function sameValue(x: Value | undefined, y: Value | undefined): boolean {
  if (!x || !y) return x === y;
  return x.kind === 'dynamic' ? y.kind === 'dynamic' && x.numeric === y.numeric : y.kind === 'static' && x.value === y.value;
}

/** Whether two states know the same, for when a loop has settled. */
function equal(a: State, b: State): boolean {
  return (
    sameMap(a.vars, b.vars, sameValue) &&
    sameSet(a.exported, b.exported) &&
    sameMap(a.functions, b.functions, (x, y) => x.maybeUndefined === y.maybeUndefined && sameSet(new Set(x.bodies), new Set(y.bodies))) &&
    sameSet(a.exportedFunctions, b.exportedFunctions) &&
    sameMap(a.aliases, b.aliases, sameAlias) &&
    a.aliasesUnknown === b.aliasesUnknown &&
    a.expandAliases === b.expandAliases &&
    a.posix === b.posix &&
    sameMap(a.hashed, b.hashed) &&
    a.hashUnknown === b.hashUnknown &&
    sameSet(a.refs, b.refs) &&
    sameMap(a.options, b.options) &&
    sameSet(a.maybeExported, b.maybeExported) &&
    sameSet(a.maybeExportedFunctions, b.maybeExportedFunctions) &&
    sameSet(a.disabled, b.disabled) &&
    sameSet(a.maybeDisabled, b.maybeDisabled) &&
    sameSet(a.integers, b.integers) &&
    sameSet(a.maybeIntegers, b.maybeIntegers) &&
    a.frames.length === b.frames.length &&
    a.frames.every(
      (frame, i) =>
        sameSet(frame.locals, b.frames[i]!.locals) &&
        sameSet(frame.unknown, b.frames[i]!.unknown) &&
        [...frame.locals].every((name) => sameOuter(frame.outer.get(name), b.frames[i]!.outer.get(name))) &&
        sameSaved(frame.saved, b.frames[i]!.saved),
    ) &&
    sameMap(a.cases, b.cases) &&
    a.cwd === b.cwd &&
    !a.failedCwd === !b.failedCwd &&
    a.failedCwd?.cwd === b.failedCwd?.cwd &&
    sameSet(a.entered, b.entered) &&
    sameMap(a.later, b.later, (x, y) => sameSet(new Set(x.map((later) => later.key)), new Set(y.map((later) => later.key))))
  );
}

/**
 * A builtin's options as Bash's getopt reads them: letters together (`-tC cmd`), a value in the rest of the word or the
 * next one, and none after `--` or the first word that isn't one. `spec` lists the letters, each followed by `:` when it
 * takes a value. A value only known at run time is `undefined`; `dynamic` when an option word is (it stops there), and
 * `bad` when Bash would refuse them all.
 */
function getopt(
  values: (string | undefined)[],
  spec: string,
): { options: [string, string | undefined][]; rest: number; dynamic: boolean; bad: boolean } {
  const options: [string, string | undefined][] = [];
  let i = 0;
  for (; i < values.length; i++) {
    const value = values[i];
    if (value === undefined) return { options, rest: i, dynamic: true, bad: false };
    if (value === '--') return { options, rest: i + 1, dynamic: false, bad: false };
    if (!value.startsWith('-') || value === '-') break;
    for (let j = 1; j < value.length; j++) {
      const at = spec.indexOf(value[j]!);
      if (at === -1 || value[j] === ':') return { options, rest: i, dynamic: false, bad: true };
      if (spec[at + 1] !== ':') {
        options.push([value[j]!, '']);
        continue;
      }
      if (j + 1 < value.length) options.push([value[j]!, value.slice(j + 1)]);
      else if (i + 1 < values.length) options.push([value[j]!, values[++i]]);
      else return { options, rest: i, dynamic: false, bad: true };
      break;
    }
  }
  return { options, rest: i, dynamic: false, bad: false };
}

/** `text` with its quotes and backslashes removed, as Bash removes them from a word. */
function unquote(text: string): string {
  return text.replaceAll(
    /\$'(?:\\[\s\S]|[^'\\])*'|'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g,
    (ansi: string, single?: string, double?: string, escaped?: string) => {
      if (ansi.startsWith("$'")) return decodeAnsiC(ansi);
      return single ?? (double === undefined ? escaped! : double.replaceAll(/\\([$`"\\\n])/g, '$1'));
    },
  );
}

/** Prompt escapes Bash decodes to a character, before it expands the prompt string. */
const promptCharacters: Record<string, string> = { n: '\n', r: '\r', a: '\u0007', e: '\u001b', '[': '', ']': '', '\\': '\\' };

/**
 * A prompt string with its escapes decoded, as Bash decodes them before expanding it: three octal digits are the low
 * byte of their value (`\444` is `$` too), `\n` a newline, and `\\` one backslash, which escapes what follows as it's
 * expanded. `dynamic`: it has an escape whose value is only known at run time (`\s` the shell's name, `\w` the
 * directory, `\$` `#` for root).
 */
function decodePrompt(text: string): { text: string; dynamic: boolean } {
  let dynamic = false;
  const decoded = text.replaceAll(/\\(\\|[0-7]{3}|D\{[^}]*\}|.)/gs, (escape, what: string) => {
    if (/^[0-7]{3}$/.test(what)) return String.fromCharCode(Number.parseInt(what, 8) & 0xff);
    if (what in promptCharacters) return promptCharacters[what]!;
    if (/^(D\{|[dhHjlstT@AuvVwW!#$])/.test(what)) dynamic = true;
    return escape;
  });
  return { text: decoded, dynamic };
}

/**
 * Where `code` has an extglob group (`@(…)`, `!(…)`, `+(…)`, `*(…)`, `?(…)`) that Bash and the parser may end at
 * different places. Bash counts parentheses, minding only quotes, backslashes and backquotes: a `)` inside `${…}` or
 * `$(case a in a) …)` ends the group, and what follows on the line is commands. The parser matches the braces and
 * reads the substitution as code, so in `[[ a == @(${x:-)} ]] ; ls #) ]]` it takes `ls` into the pattern. A group as
 * Bash reads it may hold a `${name}` with nothing in it to close or quote; any other expansion, a backquote or a line
 * break in it is where they may part.
 */
function extglobSplit(code: string): [number, number] | undefined {
  for (const opening of code.matchAll(/[?*+@!]\(/g)) {
    let depth = 0;
    let end = code.length;
    for (let i = opening.index + 1; i < code.length; i++) {
      const c = code[i]!;
      if (c === '\\') {
        i++;
      } else if (c === "'" || c === '"' || c === '`') {
        for (i++; i < code.length && code[i] !== c; i++) if (c !== "'" && code[i] === '\\') i++;
      } else if (c === '(') {
        depth++;
      } else if (c === ')' && --depth === 0) {
        end = i + 1;
        break;
      }
    }
    const group = code.slice(opening.index, end).replaceAll(/\$\{[\w@#!*?:%^,.~+\-=/[\] ]*\}/g, '');
    if (/\$[{([]|[<>]\(|`|\n|\$['"]/.test(group)) return [opening.index, end];
  }
  return undefined;
}

/**
 * A here-document's body as Bash reads it when its delimiter is unquoted: lines joined where a backslash that no other
 * backslash escapes ends one, then with `<<-`, each joined line's leading tabs removed.
 */
function hereDocLines(text: string, stripTabs: boolean): string {
  const joined = text.replaceAll(/\\([\s\S])/g, (escape, char: string) => (char === '\n' ? '' : escape));
  return stripTabs ? joined.replaceAll(/^\t+/gm, '') : joined;
}

/** Whether `node` is an expansion that's never closed, which the parser accepts without an error in a here-document. */
function unterminated(node: SyntaxNode): boolean {
  if (node.type === 'CommandExpansion')
    return node.text.startsWith('`') ? node.text.length < 2 || !node.text.endsWith('`') : !node.text.endsWith(')');
  if (node.type === 'ProcessSubstitution') return !node.text.endsWith(')');
  if (node.type === 'ArithmeticExpansion') return !node.text.endsWith(node.text.startsWith('$[') ? ']' : '))');
  if (node.type === 'ParameterExpansion') return node.text.startsWith('${') && !node.text.endsWith('}');
  return false;
}

/** Whether `node` has a here-document the parser found no end for. */
function unclosed(node: SyntaxNode): boolean {
  let found = false;
  const visit = (child: SyntaxNode) => {
    if (child.type === 'HereDoc' && !child.closing) found = true;
    else if (!found) forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/** How `declare` changes a value's case: `-u` upper, `-l` lower, `-c` capitalized. */
type Case = 'u' | 'l' | 'c';

/** A value assigned to a variable with a case attribute, as Bash stores it (ASCII only: others follow the locale). */
function cased(value: Value, how: Case | undefined): Value {
  if (value.kind === 'dynamic') return value;
  if (!how || /[^\t\n -~]/.test(value.value)) return { kind: 'dynamic' };
  const text = value.value;
  if (how === 'u') return { kind: 'static', value: text.toUpperCase() };
  if (how === 'l') return { kind: 'static', value: text.toLowerCase() };
  return { kind: 'static', value: text.slice(0, 1).toUpperCase() + text.slice(1).toLowerCase() };
}

/**
 * Puts back the variables a function call made local, as they were when `local` ran (a global assigned before it keeps
 * that value), and options `local -` saved. `outside` is the state the call started in.
 */
function restore(state: State, outside: State): void {
  const frame = state.frames.at(-1);
  state.frames = state.frames.slice(0, -1);
  if (!frame) return;
  const { saved } = frame;
  if (saved) {
    const back = <T>(now: T, then: T) => (saved.maybe && now !== then ? undefined : then);
    // POSIX mode is put back as `set` would, turning `expand_aliases` with it; `expand_aliases` itself isn't, and
    // what Bash then does with it differs from what `shopt` says: one that changed may be either.
    const posix = back(state.posix, saved.posix);
    if (posix !== undefined) {
      setPosix(state, posix);
    } else if (state.posix !== saved.posix) {
      state.posix = undefined;
      state.expandAliases = undefined;
    }
    if (state.expandAliases !== saved.expandAliases) state.expandAliases = undefined;
    for (const [name, then] of saved.set) state.options.set(name, back(option(state, name), then));
  }
  for (const variable of frame.locals) {
    const then = frame.outer.get(variable);
    if (!then) {
      frame.unknown.add(variable);
      continue;
    }
    if (then.value) state.vars.set(variable, then.value);
    else state.vars.delete(variable);
    for (const set of ['exported', 'integers', 'maybeIntegers'] as const) {
      if (then[set]) state[set].add(variable);
      else state[set].delete(variable);
    }
    if (then.cased) state.cases.set(variable, then.case);
    else state.cases.delete(variable);
  }
  // Put back or not: its value is only known at run time, and an attribute only one way has may be there.
  for (const variable of frame.unknown) {
    state.vars.set(variable, { kind: 'dynamic' });
    if (outside.integers.has(variable) !== state.integers.has(variable) || outside.maybeIntegers.has(variable)) {
      state.integers.add(variable);
      state.maybeIntegers.add(variable);
    }
    if (outside.cases.get(variable) !== state.cases.get(variable)) state.cases.set(variable, undefined);
  }
}

/** The options `local -` saves now, in a function. */
function saveOptions(state: State, maybe: boolean): void {
  const frame = state.frames.at(-1);
  if (!frame) return;
  const now: SavedOptions = {
    posix: state.posix,
    expandAliases: state.expandAliases,
    set: new Map([...followed.set].map((name) => [name, option(state, name)])),
    maybe,
  };
  // Saved again, either may be what's put back.
  frame.saved = frame.saved ? joinSaved(frame.saved, { ...now, maybe: true }) : now;
}

/** What a return puts back when `local -` ran one way or the other: a value they differ on may be either. */
function joinSaved(a: SavedOptions | undefined, b: SavedOptions | undefined): SavedOptions | undefined {
  if (!a || !b) return a || b ? { ...(a ?? b)!, set: new Map((a ?? b)!.set), maybe: true } : undefined;
  const same = <T>(x: T, y: T) => (x === y ? x : undefined);
  return {
    posix: same(a.posix, b.posix),
    expandAliases: same(a.expandAliases, b.expandAliases),
    set: new Map([...a.set].map(([name, value]) => [name, same(value, b.set.get(name))])),
    maybe: a.maybe || b.maybe,
  };
}

function sameOuter(a: Outer | undefined, b: Outer | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    sameValue(a.value, b.value) &&
    a.exported === b.exported &&
    a.integers === b.integers &&
    a.maybeIntegers === b.maybeIntegers &&
    a.cased === b.cased &&
    a.case === b.case
  );
}

function sameSaved(a: SavedOptions | undefined, b: SavedOptions | undefined): boolean {
  if (!a || !b) return a === b;
  return a.posix === b.posix && a.expandAliases === b.expandAliases && a.maybe === b.maybe && sameMap(a.set, b.set);
}

/** A variable whose value and attributes are only known at run time. */
function unknownVariable(state: State, variable: string): void {
  state.vars.set(variable, { kind: 'dynamic' });
  state.integers.add(variable);
  state.maybeIntegers.add(variable);
  state.cases.set(variable, undefined);
}

function clone(state: State): State {
  return {
    vars: new Map(state.vars),
    exported: new Set(state.exported),
    functions: new Map([...state.functions].map(([name, fn]) => [name, { bodies: [...fn.bodies], maybeUndefined: fn.maybeUndefined }])),
    exportedFunctions: new Set(state.exportedFunctions),
    aliases: new Map(state.aliases),
    aliasesUnknown: state.aliasesUnknown,
    expandAliases: state.expandAliases,
    posix: state.posix,
    hashed: new Map(state.hashed),
    hashUnknown: state.hashUnknown,
    refs: new Set(state.refs),
    secretVars: new Set(state.secretVars),
    inputs: new Map(state.inputs),
    options: new Map(state.options),
    maybeExported: new Set(state.maybeExported),
    maybeExportedFunctions: new Set(state.maybeExportedFunctions),
    disabled: new Set(state.disabled),
    maybeDisabled: new Set(state.maybeDisabled),
    integers: new Set(state.integers),
    frozen: new Map(state.frozen),
    maybeIntegers: new Set(state.maybeIntegers),
    frames: state.frames.map((frame) => ({
      locals: new Set(frame.locals),
      outer: new Map(frame.outer),
      unknown: new Set(frame.unknown),
      saved: frame.saved && { ...frame.saved, set: new Map(frame.saved.set) },
    })),
    cases: new Map(state.cases),
    cwd: state.cwd,
    failedCwd: state.failedCwd && { ...state.failedCwd },
    entered: new Set(state.entered),
    later: new Map([...state.later].map(([slot, code]) => [slot, [...code]])),
  };
}

/**
 * Shell options the walk follows besides POSIX mode and `expand_aliases`, by `set -o` or `shopt` name, each off in a
 * clean shell. `lastpipe` (unless `monitor`) runs a pipeline's last command in the shell, `localvar_inherit` gives a
 * local its outer value, `allexport` exports what's assigned or defined, and `physical` and `cdable_vars` change where
 * `cd` goes.
 */
const followed = {
  set: new Set(['allexport', 'monitor', 'physical', 'xtrace']),
  shopt: new Set(['lastpipe', 'localvar_inherit', 'cdable_vars', 'dotglob']),
};
/** The letters of `set` (and a shell's options) for the options `shellOption` knows. */
const setLetters: Record<string, string> = {
  a: 'allexport',
  m: 'monitor',
  P: 'physical',
  k: 'keyword',
  B: 'braceexpand',
  H: 'histexpand',
  x: 'xtrace',
};

/** Whether a followed option is on: `undefined` when it may be either. */
function option(state: State, name: string): boolean | undefined {
  return state.options.has(name) ? state.options.get(name) : false;
}

/** With `allexport`, what's assigned or defined is exported: `maybe` holds names exported only if it's on. */
function exportAll(state: State, name: string, exported: Set<string>, maybe: Set<string>): void {
  const on = option(state, 'allexport');
  if (on === true) maybe.delete(name);
  else if (on === false || exported.has(name)) return;
  else maybe.add(name);
  exported.add(name);
}

/** `undefined` when either may be: on when either is. */
function either(a: boolean | undefined, b: boolean | undefined): boolean | undefined {
  return a === true || b === true ? true : a === false && b === false ? false : undefined;
}

/**
 * The shell a script's first line names (`#!/bin/sh`, `#!/usr/bin/env bash`): `sh` with none, as git and the kernel
 * fall back to, and `undefined` for another program.
 */
function interpreter(text: string): 'sh' | 'bash' | undefined {
  if (!text.startsWith('#!')) return 'sh';
  // The rest of the line is one argument: a system shell's, or the shell `env` finds, with no options but `set`'s
  // (`-e`, `-eu`). Others (`env -S`, `bash --rcfile x -i`, `/tmp/sh`) run what the analysis doesn't read.
  const line = /^#![ \t]*(\S+)[ \t]*([^\n]*?)[ \t]*$/m.exec(text);
  if (!line || !isSystemPath(line[1]!)) return undefined;
  const rest = line[2]!;
  const named = basename(line[1]!);
  const program = named === 'env' ? rest : named;
  const options = named === 'env' ? '' : rest;
  if (options !== '' && !/^-[eux]+$/.test(options)) return undefined;
  if (program === 'bash') return 'bash';
  return ['sh', 'dash', 'ash', 'ksh'].includes(program) ? 'sh' : undefined;
}

/** A shell started to run a script: `sh` (dash, or Bash in POSIX mode) expands aliases. */
function shellState(state: State, cwd: string | undefined, shell: 'sh' | 'bash'): State {
  const child = childState(state, cwd);
  if (shell === 'sh') {
    child.expandAliases = true;
    child.posix = true;
  }
  return child;
}

/**
 * A shell started by this one (`bash -c`): exported variables and functions only, aliases off. Only Bash (`bash`)
 * takes the functions: another (`sh` as dash) runs the program of the same name, so with `bash` false each may or may
 * not be defined.
 */
function childState(state: State, cwd: string | undefined, bash = false): State {
  const child = freshState(cwd);
  for (const name of state.exported) {
    const value = state.frozen.get(name) ?? state.vars.get(name);
    if (value) child.vars.set(name, state.maybeExported.has(name) ? { kind: 'dynamic' } : value);
  }
  for (const name of state.exportedFunctions) {
    const fn = state.functions.get(name);
    if (!fn) continue;
    const maybe = !bash || state.maybeExportedFunctions.has(name);
    child.functions.set(name, maybe ? { ...fn, maybeUndefined: true } : fn);
    // Bash keeps a function it imports exported, so its own children have it too, redefined or not.
    child.exportedFunctions.add(name);
    if (maybe) child.maybeExportedFunctions.add(name);
  }
  child.exported = new Set(state.exported);
  child.maybeExported = new Set(state.maybeExported);
  return child;
}

/**
 * Whether a shell started as `program` expands aliases: `sh`, `dash` and the like do (POSIX says so), as does Bash
 * when interactive, in POSIX mode, or told to; `undefined` when an option only known at run time may say so.
 */
function childAliases(program: string, parsed: Parsed, child: State): boolean | undefined {
  if (program !== 'bash' || parsed.options['-i'] || parsed.options['--posix'] || child.vars.has('POSIXLY_CORRECT')) return true;
  const named = [...(parsed.options['-O'] ?? []), ...(parsed.options['-o'] ?? [])].filter((value) => value !== true);
  if (named.some((value) => value.kind === 'static' && (value.value === 'expand_aliases' || value.value === 'posix'))) return true;
  return named.some((value) => value.kind === 'dynamic') ? undefined : false;
}

/** Whether a shell started as `program` is in POSIX mode: `sh` and the like are, and Bash when told to. */
function childPosix(program: string, parsed: Parsed, child: State): boolean | undefined {
  if (program !== 'bash' || parsed.options['--posix'] || child.vars.has('POSIXLY_CORRECT')) return true;
  const named = (parsed.options['-o'] ?? []).filter((value) => value !== true);
  if (named.some((value) => value.kind === 'static' && value.value === 'posix')) return true;
  return named.some((value) => value.kind === 'dynamic') ? undefined : false;
}

/**
 * POSIX mode turned on or off by `set -o` or `shopt -o`, and with it `expand_aliases`: entering the mode turns it on,
 * leaving it off, and staying changes nothing.
 */
function setPosix(state: State, on: boolean): void {
  const was = state.posix;
  state.posix = on;
  if (was === on) return;
  state.expandAliases = was === undefined && state.expandAliases !== on ? undefined : on;
}

/** `setPosix`, when it may not happen. */
function maybePosix(state: State, on: boolean): void {
  const { posix, expandAliases } = state;
  setPosix(state, on);
  if (state.posix !== posix) state.posix = undefined;
  if (state.expandAliases !== expandAliases) state.expandAliases = undefined;
}

function freshState(cwd: string | undefined): State {
  return {
    vars: new Map(),
    exported: new Set(),
    functions: new Map(),
    exportedFunctions: new Set(),
    aliases: new Map(),
    aliasesUnknown: false,
    expandAliases: false,
    posix: false,
    hashed: new Map(),
    hashUnknown: false,
    refs: new Set(),
    secretVars: new Set(),
    inputs: new Map(),
    options: new Map(),
    maybeExported: new Set(),
    maybeExportedFunctions: new Set(),
    disabled: new Set(),
    maybeDisabled: new Set(),
    integers: new Set([...startingIntegers, ...startingMaybeIntegers]),
    frozen: new Map(),
    maybeIntegers: new Set(startingMaybeIntegers),
    frames: [],
    cases: new Map(),
    cwd,
    failedCwd: undefined,
    entered: new Set(),
    later: new Map(),
  };
}

/** What the status of the command that just ran says about where the shell is (see `State.failedCwd`). */
function decided(state: State, status: 'success' | 'failure' | 'either'): void {
  const failed = state.failedCwd;
  if (!failed) return;
  state.failedCwd = undefined;
  if (status === 'failure') state.cwd = failed.cwd;
  else if (status === 'either' && state.cwd !== failed.cwd) state.cwd = undefined;
}

/** `state` becomes what may hold after any one of `outcomes`. */
function settle(state: State, outcomes: State[]): void {
  const [first, ...rest] = outcomes;
  if (!first) return;
  Object.assign(state, clone(first));
  for (const outcome of rest) join(state, outcome);
}

/** `state` becomes what may hold after it or `other`: what differs becomes unknown, definitions add up. */
function join(state: State, other: State): void {
  for (const name of new Set([...state.vars.keys(), ...other.vars.keys()])) {
    const a = state.vars.get(name);
    const b = other.vars.get(name);
    if (!a || !b || a.kind === 'dynamic' || b.kind === 'dynamic' || a.value !== b.value)
      state.vars.set(name, { kind: 'dynamic', ...(a && b && numericValue(a) && numericValue(b) ? { numeric: true } : {}) });
  }
  // Exported on one way only, a name may not be.
  for (const [mine, theirs, maybe] of [
    [state.exported, other.exported, state.maybeExported],
    [state.exportedFunctions, other.exportedFunctions, state.maybeExportedFunctions],
  ] as const)
    for (const name of new Set([...mine, ...theirs])) if (!mine.has(name) || !theirs.has(name)) maybe.add(name);

  for (const name of other.maybeExported) state.maybeExported.add(name);
  for (const name of other.maybeExportedFunctions) state.maybeExportedFunctions.add(name);
  for (const name of other.exported) state.exported.add(name);
  for (const name of new Set([...state.integers, ...other.integers]))
    if (!state.integers.has(name) || !other.integers.has(name) || other.maybeIntegers.has(name)) state.maybeIntegers.add(name);
  for (const name of other.integers) state.integers.add(name);
  // Local on one way only, a variable may or may not be.
  state.frames.forEach((frame, i) => {
    const theirs = other.frames[i] ?? { locals: new Set<string>(), outer: new Map<string, Outer>(), unknown: new Set<string>() };
    for (const name of new Set([...frame.locals, ...theirs.locals])) {
      if (!frame.locals.has(name) || !theirs.locals.has(name) || !sameOuter(frame.outer.get(name), theirs.outer.get(name)))
        frame.unknown.add(name);
    }
    for (const name of theirs.unknown) frame.unknown.add(name);
    for (const name of frame.unknown) frame.locals.delete(name);
    frame.saved = joinSaved(frame.saved, theirs.saved);
  });
  for (const name of new Set([...state.cases.keys(), ...other.cases.keys()]))
    if (state.cases.get(name) !== other.cases.get(name)) state.cases.set(name, undefined);

  for (const name of new Set([...state.frozen.keys(), ...other.frozen.keys()])) {
    const a = state.frozen.get(name);
    const b = other.frozen.get(name);
    if (!a || !b || a.kind === 'dynamic' || b.kind === 'dynamic' || a.value !== b.value) state.frozen.set(name, { kind: 'dynamic' });
  }
  for (const name of new Set([...state.functions.keys(), ...other.functions.keys()])) {
    const a = state.functions.get(name);
    const b = other.functions.get(name);
    const bodies = [...new Set([...(a?.bodies ?? []), ...(b?.bodies ?? [])])];
    state.functions.set(name, { bodies, maybeUndefined: !a || !b || a.maybeUndefined || b.maybeUndefined });
  }
  for (const name of other.exportedFunctions) state.exportedFunctions.add(name);
  for (const name of new Set([...state.aliases.keys(), ...other.aliases.keys()])) {
    const a = state.aliases.get(name);
    const b = other.aliases.get(name);
    const value = a && b ? (a.value === b.value ? a.value : undefined) : (a ?? b)!.value;
    state.aliases.set(name, { value, maybe: !a || !b || a.maybe || b.maybe });
  }
  state.aliasesUnknown ||= other.aliasesUnknown;
  if (state.expandAliases !== other.expandAliases) state.expandAliases = undefined;
  if (state.posix !== other.posix) state.posix = undefined;
  // `undefined` is a path only known at run time, which isn't the same as no `hash -p` at all.
  for (const name of new Set([...state.hashed.keys(), ...other.hashed.keys()])) {
    if (!state.hashed.has(name) || !other.hashed.has(name) || state.hashed.get(name) !== other.hashed.get(name))
      state.hashed.set(name, undefined);
  }
  state.hashUnknown ||= other.hashUnknown;
  for (const name of other.refs) state.refs.add(name);
  for (const name of other.secretVars) state.secretVars.add(name);
  for (const [fd, files] of other.inputs) state.inputs.set(fd, [...(state.inputs.get(fd) ?? []), ...files]);
  for (const name of new Set([...state.options.keys(), ...other.options.keys()]))
    if (option(state, name) !== option(other, name)) state.options.set(name, undefined);
  // A builtin turned off on one path only may run either way after them.
  for (const name of new Set([...state.disabled, ...other.disabled])) {
    if (state.disabled.has(name) && other.disabled.has(name)) continue;
    state.disabled.delete(name);
    state.maybeDisabled.add(name);
  }
  for (const name of other.maybeDisabled) state.maybeDisabled.add(name);
  if (state.failedCwd || other.failedCwd) {
    const [mine, theirs] = [(state.failedCwd ?? state).cwd, (other.failedCwd ?? other).cwd];
    state.failedCwd = { cwd: mine === theirs ? mine : undefined };
  }
  for (const dir of other.entered) state.entered.add(dir);
  if (state.cwd !== other.cwd) state.cwd = undefined;
  // Code set in a slot on either way may be what runs there.
  for (const [slot, code] of other.later) {
    const mine = state.later.get(slot) ?? [];
    state.later.set(slot, [...mine, ...code.filter((later) => !mine.some((other) => other.key === later.key))]);
  }
}

/**
 * A trap's signal as Bash names it: any case, `SIG` optional (except before `EXIT`, `ERR`, `DEBUG` and `RETURN`), `0`
 * for `EXIT`. Other numbers stay numbers, so a reset by number never removes an action set by name.
 */
function signalName(signal: string): string {
  const name = signal.toUpperCase();
  if (name === '0') return 'EXIT';
  return /^SIG(?!(?:EXIT|ERR|DEBUG|RETURN)$)/.test(name) ? name.slice(3) : name;
}

/** What `~` stands for: `$HOME` when it's known and absolute. */
/** Locales whose every character past ASCII is made of bytes past ASCII: none, the C locale, and any in UTF-8. */
const plainCharset = /^(|C|POSIX|[\w@-]*\.utf-?8(@\w+)?)$/i;

/** Whether a loop's word names a directory that holds secrets, which a command in the loop may read whole (`grep -r x "$d"`). */
function heldDirectory(word: string, state: State): boolean {
  const resolved = resolvePath(state.cwd, word, homeOf(state));
  return [word, resolved].some((path) => path !== undefined && (secretDirectory(path) || holdsHome(path, state.cwd, homeOf(state))));
}

function xdgOf(state: State): { xdg?: string } {
  const xdg = state.vars.get('XDG_CONFIG_HOME');
  return xdg?.kind === 'static' && xdg.value.startsWith('/') ? { xdg: xdg.value } : {};
}

/** The directory tools keep the user's configuration in: `$XDG_CONFIG_HOME`, or `~/.config`. */
function configHome(call: Call): string | undefined {
  return call.xdg ?? (call.home === undefined ? undefined : `${call.home}/.config`);
}

function homeOf(state: State): string | undefined {
  const home = state.vars.get('HOME');
  return home?.kind === 'static' && home.value.startsWith('/') ? home.value : undefined;
}

/** What an arithmetic operand stands for: a number, a variable (whose value is evaluated in turn), the text it expands to, or a value only the run knows. */
type Operand = { kind: 'number' } | { kind: 'name'; name: string } | { kind: 'text'; text: string } | { kind: 'dynamic' };

function operand(value: string, parts: Word['parts'], lookup: Lookup): Operand {
  const element = /^([A-Za-z_]\w*)(?:\[[\s\S]*\])?$/.exec(value);
  if (element) return { kind: 'name', name: element[1]! };
  if (/^(?:0[xX][\da-fA-F]+|\d+(?:#[\w@]+)?)$/.test(value)) return { kind: 'number' };
  const expansion = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/.exec(value);
  if (expansion) return { kind: 'name', name: (expansion[1] ?? expansion[2])! };
  if (/^\$(?:[#?$!]|\{[#?$!]\}|\{#[^}]*\})$/.test(value)) return { kind: 'number' };
  const text = expanded(value, parts, lookup);
  return text === undefined ? { kind: 'dynamic' } : { kind: 'text', text };
}

/** The text an arithmetic operand expands to, before Bash evaluates it, when that's known. */
function expanded(value: string, parts: Word['parts'], lookup: Lookup): string | undefined {
  const simple = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/.exec(value);
  if (simple) {
    const current = lookup((simple[1] ?? simple[2])!);
    return current?.kind === 'static' ? current.value : undefined;
  }
  if (!parts) return value.includes('$') ? undefined : value;
  const resolved = resolveWord({ type: 'Word', pos: 0, end: value.length, text: value, value, parts }, lookup);
  return resolved.length === 1 && resolved[0]!.kind === 'static' ? resolved[0]!.value : undefined;
}

function numericValue(value: Value): boolean {
  return value.kind === 'dynamic' ? value.numeric === true : /^[+-]?(?:0[xX][\da-fA-F]+|0[0-7]*|[1-9]\d*)$/.test(value.value.trim());
}

/**
 * Whether a glob may match a file that holds secrets: the pattern Bash matches with, and each field it splits into, or,
 * with a part only known at run time, any name its known end allows (`$x*`).
 */
/** The file an `@file` argument names. */
function responseFile(arg: Arg): Arg[] {
  if (arg.kind === 'static') return arg.value.startsWith('@') ? [{ kind: 'static', value: arg.value.slice(1) }] : [];
  return arg.text.startsWith('@') ? [{ ...arg, text: arg.text.slice(1) }] : [];
}

/**
 * Whether a resolved directory is HOME or holds it, where the dotfiles with credentials are (`~/.netrc`, `~/.ssh`): `~`,
 * `/`, and with HOME unknown, anywhere above where the script is.
 */
function holdsHome(path: string, cwd: string | undefined, home: string | undefined): boolean {
  if (path === '~' || path === '/') return true;
  const root = home?.startsWith('/') ? resolvePath(undefined, home) : undefined;
  if (root !== undefined) return path === root || root.startsWith(`${path}/`);
  if (/^(\/home|\/Users|\/root)$/.test(path) || /^\.\.(\/\.\.)*$/.test(path)) return true;
  const from = cwd?.startsWith('/') ? resolvePath(undefined, cwd) : undefined;
  return from !== undefined && path.startsWith('/') && from.startsWith(`${path}/`);
}

/** What follows a tilde prefix `resolvePath` can't place (`~-`, `~+1`, `~2`, `~user`): `undefined` for `~`, `~+` and the rest. */
/**
 * What a path names past a descriptor, or a process's directory or root, which the kernel reads from wherever that is:
 * `/dev/fd/3/x`, `/dev/stdin/x`, `/proc/self/fd/3/x`, `/proc/self/cwd/x`.
 */
function descriptorRest(path: string): string | undefined {
  const plain = path.replaceAll(/\/(\.?\/)+/g, '/');
  return /^\/(?:dev\/(?:fd\/\d+|std(?:in|out|err))|proc\/[^/]+\/(?:task\/[^/]+\/)?(?:fd\/\d+|cwd|root))(\/.*)$/s.exec(plain)?.[1];
}

/** The end of a path whose start isn't known, with `.` and `..` folded: `/./x` and `/a/../x` are `/x`, and so is `/../x`. */
function foldedRest(rest: string): string {
  const parts: string[] = [];
  for (const part of rest.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '' && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}${parts.length > 0 && rest.endsWith('/') ? '/' : ''}`;
}

/** What follows a tilde's directory that isn't placed: `~+` is the working directory, placed when that's known. */
/** Marks a directory in `State.entered` that a relative `cd` from an unknown one may have reached. */
const guess = '?/';

/** Stands in `State.entered` for more directories than it keeps: the shell may then be anywhere. */
const anywhere = '?/*';

/** Remembers a directory a `cd` named (see `State.entered`): 32 of them, so that a loop that enters more settles. */
function enter(state: State, dir: string): void {
  state.entered.add(state.entered.size < 32 || state.entered.has(dir) ? dir : anywhere);
}

function tildeRest(path: string, cwd: string | undefined): string | undefined {
  const tilde = /^~([^/]+)(.*)$/s.exec(path);
  return tilde && (tilde[1] !== '+' || cwd === undefined) ? tilde[2] : undefined;
}

/**
 * Whether node options a package manager gives every node process (`.npmrc` `node-options`, pnpm's `nodeOptions`) only
 * tune it, as `--max-old-space-size=4096` does: any other may load code (`--import`, `--require`) or read a file.
 */
function harmlessNodeOptions(options: string): boolean {
  return options
    .trim()
    .split(/\s+/)
    .every(
      (option) =>
        option === '' ||
        /^--(?:max-old-space-size|max-semi-space-size|stack-size)=\d+$/.test(option) ||
        /^--(?:no-warnings|no-deprecation|enable-source-maps|trace-warnings|trace-deprecation|trace-uncaught)$/.test(option),
    );
}

/**
 * The entries of an npm config file as npm's `ini` reads them: a line's key and value are trimmed as
 * `String.prototype.trim` does (a BOM and a no-break space too), a quoted one is JSON-decoded, and an unquoted value ends
 * at a `;` or `#` not escaped. Keys are lowercased with `_` as `-`, and sections don't nest them: a key in one is
 * counted too.
 */
function npmrcEntries(text: string): [string, string][] {
  const unquote = (raw: string): string => {
    const value = raw.trim();
    if (/^(".*"|'.*')$/s.test(value) && value.length > 1) {
      const inner = value.startsWith("'") ? value.slice(1, -1) : value;
      try {
        const decoded: unknown = JSON.parse(inner);
        return typeof decoded === 'string' ? decoded : inner;
      } catch {
        return inner;
      }
    }
    const comment = /(?<!\\)[;#]/.exec(value);
    return (comment ? value.slice(0, comment.index) : value).trim().replaceAll(/\\([;#\\])/g, '$1');
  };
  const entries: [string, string][] = [];
  for (const line of text.split(/[\r\n]+/)) {
    if (/^\s*([;#]|$)/.test(line) || /^\[[^\]]*\]\s*$/.test(line)) continue;
    const at = line.indexOf('=');
    const key = unquote(at === -1 ? line : line.slice(0, at))
      .toLowerCase()
      .replaceAll('_', '-')
      .replace(/\[\]$/, '');
    entries.push([key, at === -1 ? 'true' : unquote(line.slice(at + 1))]);
  }
  return entries;
}

/** Whether Bash's parser reads a word as an assignment: a name, a subscript closed where its brackets do, then `=`. */
function assignmentWord(word: string): boolean {
  const name = /^[A-Za-z_]\w*/.exec(word)?.[0];
  if (name === undefined) return false;
  const close = word[name.length] === '[' ? subscriptEnd(word.slice(name.length)) : -1;
  const rest = word.slice(word[name.length] === '[' ? (close === -1 ? word.length : name.length + close + 1) : name.length);
  return /^\+?=/.test(rest);
}

/** The directory a glob with a known pattern matches in, when it's written out before any wildcard (`d/sub` of `d/sub/*`). */
function globDirectory(arg: Arg): string | undefined {
  if (arg.kind !== 'dynamic' || arg.reason !== 'glob' || arg.pattern === undefined) return undefined;
  return /^([^*?[\\]+)\/[^/]*[*?[]/.exec(arg.pattern)?.[1];
}

function globSecret(
  arg: Extract<Arg, { kind: 'dynamic' }>,
  dots: boolean | undefined,
  cwd?: string,
  home?: string,
  anywhere = false,
): boolean {
  const patterns = arg.pattern === undefined ? [arg.text] : [arg.pattern, ...arg.pattern.split(/[ \t\n]+/)];
  // A directory a tilde names that isn't placed (`~-`, `~1`) may be any: what follows its last wildcard is all that's known.
  const unplaced = patterns.map((pattern) => tildeRest(pattern, cwd)).find((rest) => rest !== undefined);
  if (unplaced !== undefined && secretSuffix(unplaced.replace(/^.*[*?[\]]/s, ''))) return true;
  // Of what comes after the part only known at run time, what follows its last wildcard is all that is certain.
  if (arg.pattern === undefined && secretSuffix((knownEnd(arg.text) ?? '').replace(/^.*[*?[\]]/s, ''))) return true;
  return patterns.some((glob) =>
    [glob, cwd === undefined ? undefined : resolvePath(cwd, glob, home)].some(
      (path) => path !== undefined && secretGlob(path, dots, anywhere && !/^[/~]/.test(path)),
    ),
  );
}
