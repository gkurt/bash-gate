import { forEachChild, type SyntaxNode } from 'unbash';
import type { Arg } from './types.ts';

/**
 * What reads secrets (`secrets:read`): files that hold credentials, variables named like one, and commands that print
 * the whole environment.
 */

/**
 * Names under any directory that hold a secret: `.env` and its variants, SSH and TLS private keys, keystores, Terraform
 * state and variables, and tools' credentials files.
 */
const secretNames =
  /^(\.env([._-].+|~)?|.+\.env|\.mylogin\.cnf|\.envrc|\.dev\.vars|id_(rsa|dsa|ecdsa|ed25519)(_sk)?|.+\.(pem|key|p12|pfx|p8|ppk|jks|keystore|kdbx|tfstate|tfstate\.backup|tfvars|tfvars\.json)|\.netrc|_netrc|\.pgpass|\.my\.cnf|\.htpasswd|\.git-credentials|\.npmrc|\.pypirc|\.dockercfg|\.vault-token|\.terraformrc|terraform\.rc|credentials\.tfrc\.json|secring\.gpg|\.s3cfg|\.boto|\.yarnrc\.yml|credentials\.json|secrets?\.(ya?ml|json)|\.(bash|zsh)_history)(~|\.(bak|orig|old|save|backup))?$/s;

/** `.env` files that hold no secret: templates (names and placeholders), and source files named after them. */
const notSecret =
  /^(\.env([._-][^.]+)*?[._-]((example|sample|template|dist|defaults)|(d\.)?[cm]?[jt]sx?|py|rb|go|rs)|(example|sample|template|dist|defaults)\.env)$/;

/** Files named for what they hold in the directory they're in (`.aws/credentials`, `.kube/config`), and their backups. */
const secretPaths = new RegExp(
  `(^|/)(${[
    String.raw`\.aws/(credentials|sso/cache/.+|cli/cache/.+)`,
    String.raw`\.kube/(?!kuberc$).+`,
    String.raw`\.docker/config\.json`,
    String.raw`\.config/gh/hosts\.yml`,
    String.raw`\.config/gcloud/.+`,
    String.raw`\.azure/.+`,
    String.raw`\.cargo/credentials(\.toml)?`,
    String.raw`\.gnupg/private-keys-v1\.d/.+`,
    String.raw`\.ssh/(?!(.+\.pub|known_hosts(\.old)?|config|authorized_keys)$).+`,
    String.raw`\.config/git/credentials`,
    String.raw`\.claude/\.credentials\.json`,
    String.raw`\.codex/auth\.json`,
    String.raw`\.config/github-copilot/.+`,
    String.raw`\.config/hub`,
    String.raw`\.config/glab-cli/config\.yml`,
    String.raw`\.gem/credentials`,
    String.raw`\.m2/settings(-security)?\.xml`,
    String.raw`\.gradle/gradle\.properties`,
    String.raw`(\.composer|\.config/composer)/auth\.json`,
    String.raw`\.config/rclone/rclone\.conf`,
    String.raw`\.oci/config`,
    String.raw`\.config/doctl/config\.yaml`,
    String.raw`\.fly/config\.yml`,
    String.raw`\.local/share/com\.vercel\.cli/auth\.json`,
    String.raw`\.config/netlify/config\.json`,
    String.raw`\.wrangler/config/default\.toml`,
    String.raw`\.config/containers/auth\.json`,
    String.raw`\.config/helm/registry/config\.json`,
    String.raw`\.gemini/oauth_creds\.json`,
    String.raw`\.bundle/config`,
    String.raw`(\.config/pip|\.pip)/pip\.conf`,
    String.raw`\.nuget/nuget/nuget\.config`,
    String.raw`etc/ssl/private/.+`,
    String.raw`proc/[^/]+(/task/[^/]+)?/environ`,
  ].join('|')})(~|.(bak|orig|old|save|backup))?$`,
  's',
);

/**
 * One file of each kind `secretNames` and `secretPaths` match, for testing a glob against: `*` stands for any one
 * directory.
 */
const examples = [
  ...'.env .env.local .env-local .env_local x.env .mylogin.cnf .env~ .envrc .dev.vars id_rsa id_dsa id_ecdsa id_ed25519 id_ed25519_sk .netrc _netrc .pgpass .my.cnf .htpasswd .git-credentials .npmrc .pypirc .dockercfg .vault-token .terraformrc terraform.rc credentials.tfrc.json secring.gpg .s3cfg .boto .yarnrc.yml credentials.json secrets.yaml secrets.yml secrets.json secret.yaml .bash_history .zsh_history'.split(
    ' ',
  ),
  ...'pem key p12 pfx p8 ppk jks keystore kdbx tfstate tfstate.backup tfvars tfvars.json'.split(' ').map((extension) => `x.${extension}`),
  ...'.aws/credentials .aws/sso/cache/x.json .aws/cli/cache/x.json .kube/config .docker/config.json .config/gh/hosts.yml .config/gcloud/x .azure/x .cargo/credentials .cargo/credentials.toml .gnupg/private-keys-v1.d/x.key .ssh/x .config/git/credentials .claude/.credentials.json .codex/auth.json .config/github-copilot/x .config/hub .config/glab-cli/config.yml .gem/credentials .m2/settings.xml .m2/settings-security.xml .gradle/gradle.properties .composer/auth.json .config/composer/auth.json .config/rclone/rclone.conf .oci/config .config/doctl/config.yaml .fly/config.yml .local/share/com.vercel.cli/auth.json .config/netlify/config.json .wrangler/config/default.toml .config/containers/auth.json .config/helm/registry/config.json .gemini/oauth_creds.json .bundle/config .config/pip/pip.conf .pip/pip.conf .nuget/nuget/nuget.config .kube/x/x .ssh/x/x etc/ssl/private/x proc/*/environ proc/*/task/*/environ'.split(
    ' ',
  ),
].map((example) => example.split('/'));

/**
 * Whether a path names a directory that holds a file `secretPaths` matches (`~/.ssh`, `~/.config`, `/etc`): a program
 * that reads it recursively (`grep -r`) reads the secret.
 */
export function secretDirectory(path: string): boolean {
  const parts = path.toLowerCase().replaceAll('\\', '/').split('/').filter(Boolean);
  return examples.some(
    (example) =>
      example.length > 1 &&
      Array.from({ length: example.length - 1 }, (_, size) => size + 1).some(
        (size) =>
          parts.length >= size && example.slice(0, size).every((part, i) => part === '*' || part === parts[parts.length - size + i]),
      ),
  );
}

/**
 * Whether a path whose end is `end` and whose start is only known at run time may name a file that holds secrets: it
 * may be any such file when nothing of its end is known, `.env` and a suffix (`.env.md`), or a file of a secret's kind
 * (`x.pem`, `credentials.json`).
 */
export function secretSuffix(end: string): boolean {
  if (end === '') return true;
  const lower = end.toLowerCase().replaceAll('\\', '/');
  if (lower.includes('/')) {
    const name = lower.slice(lower.lastIndexOf('/') + 1);
    // The directory may be any, but the name is known: `/.env`, `/.aws/credentials`, or nothing known of it (`/`). A
    // process's environment is under its number (`/proc/$$/environ`).
    if (name === '' || name === 'environ' || secretFile(lower, false) || secretFile(`x${lower}`, false)) return true;
    // The directories above a credentials file of its name may be its own: `$dir/gh/hosts.yml`, with dir `~/.config`.
    const [head = '', ...rest] = lower.split('/');
    return examples.some(
      (example) =>
        example.length > rest.length &&
        example.at(-1) === name &&
        example.at(-rest.length - 1)!.endsWith(head) &&
        secretFile([...example.slice(0, -rest.length), ...rest].join('/'), false),
    );
  }
  return secretFile(`x${lower}`, false) || secretFile(`.env${lower}`, false) || examples.some((example) => example.at(-1)!.endsWith(lower));
}

/** A file named by Windows' 8.3 short name (`ENV~1` for `.env`) may be any file it shortens. */
const shortName = /(^|\/)[^/~]{1,6}~\d+(\.[^/.]{1,3})?$/;

/**
 * Whether a path, as written, resolved or real, names a file that holds secrets. Case is ignored, as Windows and macOS
 * ignore it. `short`: a short name may be one, where the word isn't a git revision (`HEAD~1`).
 */
export function secretFile(path: string, short = true): boolean {
  // Windows opens a name with dots or blanks after it, or its unnamed stream, as the file itself (`.env.`, `.env::$DATA`).
  const lower = path
    .toLowerCase()
    .replaceAll('\\', '/')
    .split('/')
    .map((part) => (/^\.{1,2}$/.test(part) ? part : part.replace(/::\$data$/, '').replace(/[. ]+$/, '')))
    .join('/');
  const name = lower.slice(lower.lastIndexOf('/') + 1);
  return (secretNames.test(name) && !notSecret.test(name)) || secretPaths.test(lower) || (short && shortName.test(path));
}

/** A URL with a password, or with a user name long enough to be a token (`https://ghp_…@github.com`). */
const credentialUrl = /[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@:]*:[^\s/@]+|[^\s/@:]{17,})@/i;

/**
 * Whether a git config entry holds a credential that git prints as it is (`git config --list`, `git remote -v`): an
 * `extraheader` (actions/checkout keeps the job's token in one), or a URL with a password or a token in its key
 * (`url.<URL>.insteadOf`) or value.
 */
export function gitCredential(key: string, value: string): boolean {
  if (/(^|\.)extraheader$/i.test(key) && value !== '') return true;
  return credentialUrl.test(key) || credentialUrl.test(value);
}

/**
 * Whether a glob, as written, may match a file that holds secrets: filled in with the least and the most its
 * wildcards may stand for, or matching one of `examples` (`.e?v`, `~/.aws/*`). A last part with no text of its own
 * (`*`) is only tested against paths, as it matches every file, unless a wildcard may match a leading dot (`dots`:
 * `dotglob`, `GLOBIGNORE`). `anywhere`: the directory it starts in may be any.
 */
export function secretGlob(glob: string, dots = false, anywhere = false): boolean {
  const lower = loosened(glob.replace(/["']/g, '')).toLowerCase();
  // `**` under `globstar` reaches every file below where it starts: a directory that holds secrets is read whole.
  const parts = lower.split('/');
  const star = parts.indexOf('**');
  if (star !== -1 && secretDirectory(parts.slice(0, star).join('/'))) return true;
  const filled = (any: string) =>
    lower
      .replace(/\[!?\^?\]?[^\]]*\]/g, (set) => (/^\[[!^]/.test(set) ? 'x' : (set[1] ?? 'x')))
      .replaceAll('?', 'x')
      .replaceAll('*', any);
  if (secretFile(filled('')) || secretFile(filled('x'))) return true;
  const named = parts.filter(Boolean);
  if (named.length === 0) return false;
  const own = /[^*?[\]]/.test(named.at(-1) ?? '');
  const matchers = named.map((part) => (part === '**' ? undefined : globPart(part, dots)));
  // The glob's parts from `g` on against the example's from `e` to its end: `**` stands for any number of directories,
  // a hidden one too, and the file may be a backup of one (`id_rsa.bak`).
  const fits = (example: string[], g: number, e: number): boolean => {
    if (g === named.length) return e === example.length;
    const matcher = matchers[g];
    if (matcher === undefined)
      return Array.from({ length: example.length - e + 1 }, (_, k) => e + k).some((at) => fits(example, g + 1, at));
    if (e === example.length) return false;
    const part = example[e]!;
    const last = e === example.length - 1;
    const matches = part === '*' || matcher.test(part) || (last && backups.some((suffix) => matcher.test(part + suffix)));
    return matches && fits(example, g + 1, e + 1);
  };
  return examples.some((example) => {
    if (example.length === 1 && !own && !dots) return false;
    // Its first parts may stand for the directories above the example's, or (`anywhere`) where it starts for one of
    // the example's own.
    return named.some((_, skip) => fits(example, skip, 0)) || (anywhere && example.slice(1).some((_, k) => fits(example, 0, k + 1)));
  });
}

/** What a backup of a file adds to its name, as `secretNames` reads it. */
/**
 * The directories that hold secrets which a pattern for a directory may name: `~/.ss?` is `~/.ssh`, and `~/.c*g/g*`
 * `~/.config/gcloud`. A wildcard matches a leading dot only with `dots`.
 */
export function secretDirectories(pattern: string, dots = false): string[] {
  const parts = pattern.toLowerCase().split('/');
  const found = new Set<string>();
  for (const example of examples) {
    const dirs = example.slice(0, -1);
    // The system's (`etc/ssl/private`, `proc`) are from the root: a pattern elsewhere names a directory of its own.
    if (!dirs[0]?.startsWith('.') && !pattern.startsWith('/')) continue;
    for (let size = 1; size <= Math.min(dirs.length, parts.length); size++) {
      const tail = parts.slice(-size);
      if (dirs.slice(0, size).every((dir, i) => dir !== '*' && globPart(tail[i]!, dots).test(dir)))
        found.add([...parts.slice(0, -size), ...dirs.slice(0, size)].join('/'));
    }
  }
  return [...found];
}

const backups = ['~', '.bak', '.orig', '.old', '.save', '.backup'];

/**
 * A glob with what the checks below don't read made wider, as Bash may match more with it: an escaped character as
 * itself (`.e\\nv` matches `.env`), and a set that's negated or holds a class (`[!A-Z]`, `[[:alpha:]]`, `[[=e=]]`) as
 * `?`. Case is ignored after, which a negated set would turn around.
 */
function loosened(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (char === '\\' && i + 1 < glob.length) {
      out += glob[++i];
      continue;
    }
    if (char !== '[') {
      out += char;
      continue;
    }
    // Where Bash closes the set: a `]` first (after `!` or `^`) is a member, and so is one inside `[:…:]`, `[=…=]`, `[.….]`.
    let j = i + 1;
    if (glob[j] === '!' || glob[j] === '^') j++;
    if (glob[j] === ']') j++;
    let classes = false;
    for (; j < glob.length && glob[j] !== ']'; j++) {
      const open = glob[j] === '[' ? glob[j + 1] : undefined;
      if (open !== ':' && open !== '=' && open !== '.') continue;
      const close = glob.indexOf(`${open}]`, j + 2);
      if (close === -1) continue;
      classes = true;
      j = close + 1;
    }
    if (j >= glob.length) {
      out += char;
      continue;
    }
    const set = glob.slice(i, j + 1);
    // A range may hold more than its bounds' case says (`[A-z]` holds `_`): read as `?`.
    const ranged = /[^[]-[^\]]/.test(set.slice(1, -1));
    out += classes || ranged || /^\[[!^]/.test(set) ? '?' : set.replaceAll(/\\([\s\S])/g, '$1');
    i = j;
  }
  return out;
}

/** One part of a path glob as a regular expression: a wildcard first doesn't match a leading dot, unless `dots`. */
function globPart(glob: string, dots: boolean): RegExp {
  if (/[@!+?*]\(/.test(glob)) return /^/;
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    const end = char === '[' ? glob.indexOf(']', i + 2) : -1;
    if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (end !== -1) {
      const set = glob.slice(i + 1, end);
      const negated = /^[!^]/.test(set);
      source += `[${negated ? '^' : ''}${(negated ? set.slice(1) : set).replace(/[\\\]^[]/g, '\\$&')}]`;
      i = end;
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  try {
    return new RegExp(`^${!dots && /^[*?[]/.test(glob) ? '(?!\\.)' : ''}${source}$`);
  } catch {
    return /^/;
  }
}

/**
 * A variable named like a secret: one of its `_`-separated words ends in TOKEN, SECRET, PASSWORD, PASSWD, PASSPHRASE,
 * CREDENTIALS or APIKEY (`PGPASSWORD`), is PWD, PAT or SSHPASS (`MYSQL_PWD`, `GITHUB_PAT`), or it ends in KEY
 * (`OPENAI_API_KEY`). One that holds a credential inside another value too: a word PASS, DSN or JWT (`DB_PASS`,
 * `SENTRY_DSN`), a key encoded (`…_KEY_BASE64`, `…_KEY_PEM`), a cookie, and a URL with one in it (a database's or
 * a queue's `…_URL` or `…_URI`, `…_CONNECTION_STRING`, `…_WEBHOOK`). A last word that ends in KEY with no `_` is one too
 * (`SSHKEY`, and so `MONKEY`), but a public key's (`PUBKEY`). Not one named for where a secret is (`PASSWORD_STORE_DIR`) or meant to be public
 * (`NEXT_PUBLIC_…`), nor a count of tokens (`MAX_TOKENS`, `TOKEN_LIMIT`), nor the working directory. Upper case only:
 * the environment's names are, and a script's own `token` or `key` is rarely one.
 */
/** A database's or a queue's address, which carries its password: `DATABASE_URL`, `MONGODB_URI`, `REDIS_URL`. */
const databaseUrl =
  /(^|_)(DATABASE|DB|MONGO(DB)?|REDIS|POSTGRES(QL)?|PG|MYSQL|MARIADB|MSSQL|SQLSERVER|AMQP|RABBITMQ|KAFKA|ELASTIC(SEARCH)?|CLICKHOUSE|COCKROACH(DB)?|NEON|SUPABASE|TURSO|JDBC)(_[A-Z0-9]+)?_(URL|URI)(_[A-Z0-9]+)*$/;

export function secretVariable(name: string): boolean {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name) || name === 'PWD' || name === 'OLDPWD') return false;
  const words = name.split('_');
  if (words.some((word) => /^(PUBLIC|MAX|MIN|NUM|COUNT|LIMIT|BUDGET)$/.test(word)) || /^(DIR|FILE|PATH)$/.test(words.at(-1)!)) return false;
  return (
    words.some(
      (word) =>
        /(TOKENS?|SECRETS?|PASSWORDS?|PASSWD|PASSPHRASE|CREDENTIALS?|APIKEY)$/.test(word) || /^(PWD|PAT|SSHPASS|PASS|DSN|JWT)$/.test(word),
    ) ||
    (words.at(-1)!.endsWith('KEY') && !/PUB(LIC)?KEY$/.test(words.at(-1)!)) ||
    /^(WEBHOOK|COOKIES?)$/.test(words.at(-1)!) ||
    /(^|_)(KEY_(BASE64|B64|JSON|PEM|HEX|DER)|CONNECTION_STRING|WEBHOOK_URL)$/.test(name) ||
    databaseUrl.test(name)
  );
}

/**
 * A variable code expands: by name, or `indirect`, the one another's value names (`${!x}`). `arithmetic`: in
 * arithmetic, where a value that names a variable is evaluated in turn (`x=GITHUB_TOKEN; $(( x ))`).
 */
export interface Expanded {
  name: string;
  indirect: boolean;
  arithmetic: boolean;
  /** Only its length, a slice of it or a mask (`${#x}`, `${x:0:4}`, `${x//?/*}`): not the value whole. */
  partial?: true;
}

/** The names arithmetic text evaluates: words that aren't numbers (`0x1f`, `16#ff`). */
export function arithmeticNames(text: string): string[] {
  return text.match(/(?<![\w#])[A-Za-z_]\w*/g) ?? [];
}

/** `[[ ]]` operators that evaluate both sides as arithmetic. */
const numeric = /^-(eq|ne|lt|le|gt|ge)$/;

/**
 * The variables a command's words, redirections, here-documents and arithmetic expand, but not those in its
 * substitutions. `${x:+y}` expands y, not x, and `${!x*}` and `${!x[@]}` only names and keys. Arithmetic evaluates the
 * names in it: `(( ))`, `$(( ))`, a subscript (`a[X]=1`, `${a[X]}`), an offset (`${x:X}`), `[[ X -eq 0 ]]`.
 */
export function expandedNames(node: SyntaxNode): Expanded[] {
  const names: Expanded[] = [];
  const evaluated = (text: string | undefined) => {
    for (const name of arithmeticNames(text ?? '')) names.push({ name, indirect: false, arithmetic: true });
  };
  const visit = (item: SyntaxNode, arithmetic: boolean) => {
    if (item.type === 'Script') return;
    const inner = arithmetic || item.type.startsWith('Arithmetic');
    if (item.type === 'SimpleExpansion') names.push({ name: item.text.slice(1), indirect: false, arithmetic: inner });
    if (item.type === 'ParameterExpansion') {
      const { parameter, prefix, index, operation } = item;
      const listed = operation?.type === 'Names' || index?.value === '@' || index?.value === '*';
      const alternative = operation?.type === 'Default' && operation.operator.endsWith('+');
      // A slice from a place past the start, or of a length given: `${x:0}` and `${x:0:${#x}}` are all of it, and so
      // may a replacement be (`${x/#/}`).
      const plain = (word: { value: string } | undefined) => word !== undefined && /^\s*-?\d+\s*$/.test(word.value);
      const cut =
        operation?.type === 'Slice' && (plain(operation.length) || (plain(operation.offset) && Number(operation.offset.value) !== 0));
      // Every character replaced is a mask (`${x//?/*}`).
      const masked = operation?.type === 'Replace' && /^\$\{\w+\/\/\?\//.test(item.text);
      const partial = prefix === '#' || cut || masked;
      if (prefix === '!') {
        if (!listed) names.push({ name: parameter, indirect: true, arithmetic: inner });
      } else if (!alternative) {
        names.push({ name: parameter, indirect: false, arithmetic: inner, ...(partial && !inner ? { partial: true as const } : {}) });
      }
      if (!listed) evaluated(index?.value);
      if (operation?.type === 'Slice') [operation.offset, operation.length].forEach((word) => evaluated(word?.value));
    }
    if (item.type === 'Assignment') evaluated(item.index?.value);
    if (item.type === 'ArithmeticWord') evaluated(item.value);
    const both = item.type === 'TestBinary' && numeric.test(item.operator);
    if (both) [item.left, item.right].forEach((word) => evaluated(word.value));
    forEachChild(item, (child) => visit(child, inner || both));
  };
  visit(node, false);
  return names;
}

/**
 * Whether a program prints the environment, or a variable in it named like a secret: `printenv`, `env` with no
 * command, `export` and `declare -p` with no names, `set` alone, `ps e`, awk's `ENVIRON` (in its spec), jq's `env` and
 * `$ENV`, yq's `env()` and `strenv()`.
 */
export function printsEnvironment(program: string | null, argv: Arg[], runs: boolean): boolean {
  const args = argv.slice(1);
  const names = args.filter((arg) => arg.kind === 'dynamic' || !/^[-+]/.test(arg.value));
  const named = (arg: Arg) => arg.kind === 'dynamic' || secretVariable(arg.value.split('=')[0]!);
  switch (program) {
    case 'printenv':
      return names.length === 0 || names.some(named);
    case 'env':
      return !runs;
    case 'export':
    case 'declare':
    case 'typeset':
    case 'local': {
      // `-p` with other letters (`-px`, `-gp`) prints the names it's given too; `local -p` a caller's, inherited.
      const printing = (arg: Arg) => arg.kind === 'dynamic' || /^-\w*p/.test(arg.value);
      const prints = program === 'export' || args.some((arg) => arg.kind === 'dynamic' || /^-\w*[px]/.test(arg.value)) || args.length === 0;
      // With no names, every variable is listed, or those with an attribute (`declare -g`, `declare +x`): only `-f`
      // and `-F` list functions instead, and `local -` saves the options.
      const lists = !args.some(
        (arg) => arg.kind === 'static' && (/^-\w*[fF]/.test(arg.value) || (program === 'local' && arg.value === '-')),
      );
      return names.length === 0 ? program === 'export' || lists : prints && args.some(printing) && names.some(named);
    }
    case 'set':
      return args.length === 0;
    case 'ps':
      return psEnvironment(args);
    case 'jq':
    case 'gojq':
    case 'jaq': {
      const filter = jqFilter(args);
      // jq before 1.8 reads `--library-path` as `-L` with its value attached, so the word after is the filter.
      const library = args.findIndex((arg) => arg.kind === 'static' && arg.value === '--library-path');
      const after = library === -1 ? undefined : args[library + 1];
      if (after?.kind === 'static' && jqReadsEnvironment(after.value)) return true;
      return filter === 'file' || filter?.kind === 'dynamic' || (filter !== undefined && jqReadsEnvironment(filter.value));
    }
    case 'yq': {
      // `env()`, `strenv()`, `envsubst`, `$ENV`, files loaded by name (`load_str`, `load_props`), and `eval`, which
      // runs a string built at run time as an expression.
      const reads = /\b(str)?env\s*\(|envsubst|\$ENV\b|\bload(_\w+)?\s*\(|\beval\s*\(/;
      return args.some(
        (arg, i) =>
          (arg.kind === 'dynamic' && !args.slice(0, i).some((before) => before.kind === 'dynamic' || !before.value.startsWith('-'))) ||
          (arg.kind === 'static' && (reads.test(arg.value) || arg.value.startsWith('--from-file'))),
      );
    }
    case null:
    default:
      return false;
  }
}

/**
 * Whether a jq filter reads the environment (`env`, `$ENV`) or a file as data (`import "f" as $x`). `env:` is a key only
 * where an object's key goes (`{env: 1}`, `{a: 1, env: 2}`); in a slice it's evaluated (`.[env:]`).
 */
export function jqReadsEnvironment(filter: string): boolean {
  if (/\$\s*ENV\b|\b(import|include)\b/.test(filter)) return true;
  for (const match of filter.matchAll(/(^|[^\w$.])env\b/g)) {
    const at = match.index + match[1]!.length;
    if (!/^env\s*:(?!:)/.test(filter.slice(at)) || !keyPlace(filter.slice(0, at))) return true;
  }
  return false;
}

/** Whether what comes next in a jq filter after `before` is an object's key: right after a `{` or a `,` inside one. */
function keyPlace(before: string): boolean {
  if (!/[{,]\s*$/.test(before)) return false;
  const open: string[] = [];
  for (const char of before) {
    if ('{[('.includes(char)) open.push(char);
    else if ('}])'.includes(char)) open.pop();
  }
  return open.at(-1) === '{';
}

/**
 * Whether ps shows processes' environments: procps' BSD-style `e`, a word of letters with no dash anywhere among its
 * arguments, or BSD's `-E`. A word an option takes (`-o user`) is skipped.
 */
function psEnvironment(args: Arg[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.kind === 'dynamic') return true;
    const { value } = arg;
    if (value.startsWith('--')) {
      if (/^--(format|sort|pid|ppid|quick-pid|user|User|group|Group|tty|sid|cols|columns|lines|rows|width)$/.test(value)) i++;
    } else if (value.startsWith('-')) {
      if (value.includes('E') || (value.includes('e') && unixFails(value.slice(1)))) return true;
      // The first letter that takes a value takes the rest of the word (`-oargs`), or the next word when it's last.
      if (value.search(/[CGgOopqstUu]/) === value.length - 1) i++;
    } else {
      // A BSD word may end in a process list (`e1234`, `ep1234`).
      if (value.includes('e')) return true;
      if (/[OoptUk]$/.test(value)) i++;
    }
  }
  return false;
}

/**
 * Whether procps may read a dash word's letters as BSD options, as it does when they aren't Unix ones (`-xe`), or an
 * option's attached value may not be one it takes (`-ue`, `-auxe`): its `e` then shows the environment.
 */
function unixFails(letters: string): boolean {
  for (let i = 0; i < letters.length; i++) {
    const letter = letters[i]!;
    if ('AacdeFfHjLlMmNPTVwyZ'.includes(letter)) continue;
    return !'CDGgOopqstUu'.includes(letter) || i < letters.length - 1;
  }
  return false;
}

/** jq's filter: its first argument that isn't an option or an option's value, or `file` when it's read from one. */
function jqFilter(args: Arg[]): Arg | 'file' | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.kind === 'dynamic') return arg;
    const { value } = arg;
    if (/^--(arg|argjson|slurpfile|rawfile)$/.test(value)) i += 2;
    else if (/^(-L|--indent|--library-path)$/.test(value)) i++;
    else if (value === '--from-file' || /^-[a-zA-Z]*f/.test(value)) return 'file';
    else if (value === '--') return args[i + 1];
    else if (!value.startsWith('-') || value === '-') return arg;
  }
  return undefined;
}
