## bash-gate@0.5.3

### Git options read as git reads them, and what they read or open

What follows a short option the spec doesn't know may be its value, and is checked as a file it may read (`git blame
-S.env f`, `git show -L1,2:.env`). `git commit -uno` is `--untracked-files=no`, not `-n`, so its hooks are followed.
`--pathspec-from-file` is a file git reads, also as a separate word (`git add --pathspec-from-file .env`). A message
taken back (`git commit -m x --no-message`), `git tag --trailer` and `git restore -p` may open the editor
(`exec:arbitrary`). `strings @file` reads the response file, and `jq --library-path env` asks, as jq before 1.8 takes
`env` for the filter.

### A variable a word assigns, seen by a substitution written before it

Bash expands a command's words first, then each of its assignments, then its redirections, wherever each is in the
text. A substitution in an assignment or a redirection was read with the variables as they were before the command,
so in `c=; x=$($c -rf ~) true ${c:=rm}` the `$c` was taken for nothing, and Bash ran `rm`. The same held for a
here-string and a here-document's body, and for an assignment-only command's redirections against its own
assignments. When a command's words assign a variable, the substitutions in its assignments and redirections are now
read again with what they assigned.

### More ways of printing secrets are `secrets:read`

Reading HOME or a directory that holds it recursively (`grep -r '' ~`, `rg --hidden '' ..`, `diff -r ~ x`) reads the
credentials its dotfiles hold. A process's environment by a number only known at run time (`cat /proc/$$/environ`, `cd
/proc/$$ && cat environ`) is the environment. `declare` and `local` with options but no names (`declare -g`, `declare
+x`) list every variable. kubectl's template named in the output format (`-o go-template-file=.env`) is a file it
reads. A git pathspec is checked as the glob it is, past its magic (`git grep --no-index -e '' -- '.e*'`, `git show HEAD
-- ':(top).env'`).

### A command's redirections don't see its temporary assignments

When a word of a command assigns a variable, the substitutions in its redirections are read again with what the words
assigned. They were read after the command's own assignments had been put in place, which Bash's redirections never
see (`x=a true > $x.out` writes `.out`). A harmless temporary value hid the real one:
`c=; c=echo true <<< "$($c echo m)" ${c:=touch}` was read as running `echo`, and Bash ran `touch`. They are now read
before the temporary assignments are made.

### Follow `unset -n` and `export +x` as Bash does

`unset -n` now unsets only a nameref, as Bash does: `x=rm; unset -n x; $x -rf /` runs `rm`, where the analysis had x
unset. And `export` and `readonly` take no `+` options: Bash refuses a word like `+i` as a name and goes on, so
`export +i x=rm` assigns and exports x, and `export +x x` leaves x exported.

### A logical `cd` with a directory missing before a later `..`

With a symlink `l` to `../outside/deep` and no `deep` in the project, `cd l/../deep/.. && echo x > f` wrote `outside/f`
while the analysis kept the script in the project, and `git status` after it read the other repository's config. Bash
looks for the directory before each `..`, and when one isn't there it changes directory as the kernel reads the path,
up from where the symlink leads; only the folded path as a whole was looked for. Each directory before a `..` is now
looked for too, and without a filesystem such a path leaves the directory unknown.

### The environment through a descriptor, an escaped TOML key, and names a URL doesn't give

- `cat /dev/fd/3/environ 3< /proc/self` printed the environment unseen. A file named `environ` under any name in
  `/proc` or `/dev` is the environment.
- A workspace root above the project written `["workspace"]` was missed, so `cargo build` ran its build scripts
  as the project's own. A manifest with an escape in it may have the key.
- `curl -O` with `{a,b}` or `[1-3]` in the URL writes a file for each, and `--url` names one as an operand does; `wget
  -i`, `wget -r` and a URL with a query write names the URL doesn't give. Each is a write only known at run time.
- `git clone` takes blanks and control characters out of the directory's name and adds `.git` with `--bare`.
- gawk's `inplace` is also seen as `-f inplace.awk` and `--load=inplace`, and a word only known at run time may be
  awk's `-iinplace` under a rule on writes.

### Traps and prompt strings run in the function they fire in

`PS4='$(local c=rm; $c -rf /)+ '` set outside a function and expanded under `set -x` in one was walked with `local`
doing nothing, and allowed. Code set to run later is now walked in the function it runs in. A trap reset in a function
(`trap - DEBUG`, `RETURN`, `ERR`) is put back as it returns, as Bash does.

### A git alias that names a git command is read as that command

With a filesystem, `git st` under `alias.st = status` is now `git status`, and `git pf` under
`alias.pf = push --force` is a forced push: before, every alias was an unknown subcommand, which asks. An alias of an
alias is followed too, and the invocation keeps the words typed as its `argv`.

The alias is followed only when every config git may read agrees on it: the system's, the user's, each repository's
it may take from the working directory, what they include (conditional includes too), and `-c`. It stays unknown with
a shell alias (`!…`), definitions that differ, a config that isn't known or that the script may have changed, a
`GIT_*` variable, an option that moves the repository (`--git-dir`), or a program `git-<name>` that is or may be on
`PATH`, which git runs first. Git's own commands, which an alias never replaces, are those of git 2.54.

### A nameref named like a variable Bash reads itself

`declare -n PS4=y; y='$(cat .env >&2)'; set -x; :` ran `cat .env` unseen, and `declare -n PATH=y`, `declare -n HOME=y`,
`declare -n IFS=y` and `declare -n POSIXLY_CORRECT=y` changed what runs, what `~` is, how words split and whether
aliases expand: Bash reads the variable under the nameref's name, and the programs it starts get the nameref's own
value. Declaring a nameref is now judged as assigning its name a value only known at run time.

### A here-document's lines are joined before its substitutions are read

With its delimiter unquoted, Bash joins a here-document's lines at a backslash and a newline before it reads anything
in them, quotes included, and `<<-` then removes each joined line's leading tabs. `cat <<EOF` with
`$(cat $'.en\`⏎`v')` in it was allowed, where Bash reads `.env`. The text Bash reads is now walked instead.

### `declare POSIXLY_CORRECT` with no value changes POSIX mode

Bash leaves POSIX mode (turning `expand_aliases` off) on `declare POSIXLY_CORRECT`, and enters it on `declare -a
POSIXLY_CORRECT`, which made an alias of `rm` predicted as what it named. Both are unknown after it now. `hash NAME`
for a name a function or builtin has leaves a `hash -p` path in place, which is now only known at run time.

### A secret read by a relative name after a `cd` that may have failed

After `cd ~/.ssh;` (with `;`, not `&&`) the shell is in `~/.ssh` or still where it was, and the analysis kept neither:
`cd ~/.ssh; cat mykey`, `cd ~/.azure; cat msal_token_cache.json` and `cd ~/.kube; cat ~+/config` were allowed with no
`secrets:read`. The directories a `cd` named are now remembered, and a relative name or `~+` is checked in each of them
when the working directory is no longer known.

### More variables named like a secret: database URLs, webhooks, cookies, encoded keys

Expanding one of these is now `secrets:read`: a database's or a queue's `…_URL` or `…_URI` (`MONGODB_URI`, `REDIS_URL`,
`POSTGRES_URL`), a name whose last word is `WEBHOOK`, `COOKIE` or `COOKIES`, a key by its encoding (`…_KEY_JSON`,
`…_KEY_PEM`, `…_KEY_HEX`, `…_KEY_DER`), and a last word that ends in `KEY` with no `_` before it (`SSHKEY`,
`PRIVATEKEY`; `MONKEY` too, but not `PUBKEY` or `PUBLICKEY`).

### A program's name in another case or with `.exe` may match a rule for it

`GIT push --force` and `git.exe push --force` run git where the filesystem ignores case, or on Windows; a policy that
allows by default and denies `git push --force` allowed them. They may now match the rule, and are read with git's
spec. `recommended` also asks for writes to `~/Library`, `~/AppData` and PowerShell's profiles, where macOS and Windows
keep what runs at login and the agents' and editors' settings.

### An arithmetic assignment that Bash doesn't make, or makes to one element

- `x='b[$(cmd)]'; (( 1 || (x = 0) )); echo $((x))` was allowed: the assignment was taken as made, so `x` as a number,
  and Bash, which never got to it, ran `cmd`. The same after an error (`1/0, x = 0`), in a word Bash doesn't expand
  (`${y:-$((x=0))}`), in a `case` pattern after the one that matched, to one element (`(( a[1] = 0 ))`), and in an
  associative array's key (`h[x=0]=1`), which assigns nothing. A variable an arithmetic assignment names is a number
  after it only if it was one, or unset, before.
- `ls {a[p]}>/dev/null` evaluates the subscript `p`, which wasn't followed, and `{a['$(cmd)']}>f` runs `cmd` where the
  parser read a word and a redirection. The first is walked now; the second is a `parse-error` finding.

Cost: `s=abc; (( s = 3 )); echo $((s))` asks, where a variable holding text is assigned in arithmetic and read in it.

### An expansion error may skip the rest of its line, and `enable NAME` loads a shared object

Bash skips the rest of a line when an expansion fails (`$((1/0))`, `${x:1:-5}`, a bad `${!x}`) or a read-only variable is
assigned (`UID=0`): `UID=0; rm() { :; }` on one line and `rm -rf ~` on the next was allowed, though `rm` was never
defined. What follows such a place may now see the shell as it was there, and Bash's own read-only variables are
read-only to the analysis too. `enable` of a name that is no builtin loads one from a shared object (`loads-code`).

### Rules match `rm -rf /*`, a program's unnamed writes, and allow `**` only under the start

A glob argument spelled as a deny rule's glob (`rm -rf /*`, `~/*`, `../*`) matches it: denied, where it asked. A
program with no spec may match a `writes` deny or ask rule (`install x ~/.bashrc` under `deny({ writes: … })` with
`default: 'allow'`). An allow rule's relative glob no longer matches paths outside the start (`**/*.log` and
`../../etc/x.log`). A read whose real path isn't known (a checkout may bring in a symlink, or the filesystem didn't
say) may read a secret.

### A quoted `$` in an expansion before a line continuation

`echo "${u:-"$"\` and a newline then `("rm -rf /)"}"` runs `rm -rf /`: Bash joins the lines and reads the `$` with the
`(` after it as a substitution. It was allowed; it's now a `parse-error` finding, as a bare `$` before a line
continuation is. After `$$` (`"${u:-$$"""$"("rm -rf /)"}"`), the `"` starts no `$"…"`, so `$(` is left too: it was
allowed, and is now denied.

### An alias whose text ends a line, after a here-document opened on it

With a here-document opened earlier on the line, or before the command's name (`<<D e r`), Bash reads its body at
the first line break in an alias's text and goes on reading the alias: what it runs after was missed. That's now an
`unknown-alias` finding, as it already was for a here-document among the command's own words.

### Aliases as Bash 5.3 reads them

Bash 5.3 looks the next word up whenever the alias text it has just read ends in a blank, at any depth of a chain;
Bash 5.2 goes by the outermost text only. With `alias v=q q='env '` and `alias ls=cat`, `v ls z` runs `env cat z` on
5.3 and `env ls z` on 5.2. Bash 5.3 also looks up no target of `&>`, where 5.2 does after a blank-ending alias, and
stops looking at a `|`, `;` or `&`, where 5.2 goes on to the word after a quoted command. The analysis read every alias
as 5.2 does, which was a wrong allow on 5.3.

An alias is now read both ways. Where the two differ, the command is judged by what either version runs: it is allowed
only when both readings are, and denied when one is.

`bash-gate/trace` no longer refuses `env -i ls` or `command -p ls` where `/usr/bin/ls` is itself a symlink, as it is in
Ubuntu 26.04.

### git: the apply backend's hooks, config keys that name a file, and its own files as links

With a filesystem given:

- `git rebase --apply`, `--whitespace=fix` and `rebase.backend = apply` run `applypatch-msg`, `pre-applypatch` and
  `post-applypatch`, which weren't followed for a rebase or a pull.
- A repository's config can name a file git reads by itself and prints a line of: `blame.ignoreRevsFile`,
  `fetch.fsck.skipList`, `commit.template` (with `commit.cleanup = verbatim` the file becomes the commit's message),
  `mailmap.file`, `core.attributesFile`. One that names a file that holds secrets is now a finding, as the option on
  the command line already was a secret read.
- `.git/shallow`, `.git/info/grafts`, `.git/objects/info/alternates`, a stopped rebase's `head-name`, `BISECT_START` and
  `MERGE_MSG` are read by `git status` and `git log` and printed from in an error or a status line. One that is a
  link to another file is a finding.

### A descriptor joined to its redirection across a line, and a file before a `..`

- `awk 2\`, a newline and `>/dev/null 'BEGIN{system("…")}'` ran the program unseen: Bash joins the lines into
  `2>/dev/null`, and the parser kept `2` as awk's first word, which made the program a file to read. A number or
  `{name}` before a line continuation and a redirection is now a `parse-error` finding.
- A logical `cd l/../f/..` where `f` is a file, not a directory, goes the kernel's way as it does when `f` isn't there:
  the name before a `..` must be a directory.
- A database's URL of a kind is a secret's name too: `DATABASE_URL_UNPOOLED`, `POSTGRES_URL_NON_POOLING`.

### `env` in a jq slice reads the environment

`gh pr view 1 --json title --jq '.[env:]'` was allowed: `env:` was taken for an object's key wherever it stood, but in a
slice jq evaluates `env`, and gojq's error prints the start of the environment. It's a key now only where an object's
key goes.

### A callback's arguments reach builtins too

`compgen -C eval 'code'` runs `eval` with the word compgen hands it, so the word is code: the analysis walked `eval`
with no arguments and saw nothing. A builtin in code that runs with arguments appended (`mapfile -C`, `compgen -C`,
`complete -C`, a git shell alias) now gets them as a program does, and `eval` there is a `dynamic-script` finding.

### git's `remote.<name>.proxy`, `http.curloptResolve` and `reflog write`

`git -c remote.origin.proxy=… show HEAD~1:big` and `git -c http.curloptResolve=… log -p` were allowed with no effect:
in a partial clone, a command that reads a blob it lacks fetches it, through that proxy or from that address. Both keys
are now ones that change where git runs, as `http.proxy` is. `git reflog write` adds an entry to a ref's log: a write
under `.git`.

### Files a list names, directories diff and file -m read, and ignore files that let rg read hidden ones

`sort --files0-from`, `wc --files0-from`, `md5sum -c` and `file -f` read files only known at run time. `diff` given a
directory compares each file in it, hidden ones too, with or without `-r` (`--rec`). `file -m` takes a `:` list of
magic files or a directory. With `fs`, an ignore file rg reads with a `!` line (`!.env`), or one the script may have
written, makes rg read hidden files.

### Writes into a git directory through a symlink, from a subdirectory, and with any `HEAD` git takes

The check on writes that land where git reads config and hooks under another name than `.git` missed five roads, each
an allow after which git ran the file written:

- A `HEAD` git takes but the check didn't: `ref:refs/heads/main` with no space or a tab, a hash in capitals, and a
  `HEAD` that is a symlink to a branch with no file (an `unknown-file` finding, as it has nothing to read).
- A working directory reached through a symlink, where the included config file and the linked hooks directory were
  compared by a path that never matched. A write is now judged as written and by where it really lands.
- A second symlink into the directory `.git/hooks` links to.
- The `hooks` link of a git directory a `.git` file or `commondir` names.
- A working directory below the repository's: the repository is now the one git finds from there up.

### awk's regular expressions after `$` and around a class, and a redirect on a continued line

Reading an awk program's strings and regular expressions went wrong in four places, each hiding a `system`, an
`ENVIRON` or a redirect behind text taken for a string or an expression. A `/` after `$` starts a regular expression
(`$/"/`), not a division. A `/` after a class in a bracket expression (`/[[:alpha:]/]x,/`) is still in the bracket. A
`print` carries on over a line break after a `,`, `&&`, `||`, `?`, `:` or a comment, so a `>` on the next line is its
redirect. And where the program is searched as written, a `>` anywhere after a `print` counts again, as it did before.
A `/` after `)`, `++` or `--`, and a `/` or a backslash in a bracket expression, leave the program searched as written.

`sed -e '$a\'`, an `a` with no text, is followed again.

### An alias right before a redirection in an alias's text

With `alias v=q q='e>' e='echo '`, Bash runs `v ls z` as `ls z > echo`: it has read the `>` before `e`'s text, so the
first word of that text is the file and the word after it is the command. The analysis read it as `echo z > ls`, and
allowed whatever `ls` was an alias for. An alias directly before `<`, `>` or `&>` inside an alias's text now asks
(`unknown-alias`). With a blank between them Bash reads the text in order, and nothing changes.

### `git help` printing a file through groff's macro files in the home directory

`git help log` and `git log --help` show the page with man, whose groff reads `an.tmac`, `man.local` and other macro
files from the home directory. One of them may include any file by its absolute path (`.so /home/me/.ssh/id_rsa`),
and the page then prints it. From a working directory that is the home directory, writing such a file and running
`git help log` were both allowed. `recommended` now asks about writes to `~/*.tmac`, `~/man.local` and `~/mdoc.local`,
and with `fs`, `git help` and `git <command> --help` are an `exec-config` finding when one of those files is there or
the script may have written it.

### trace: `~+`, `~-` and `~user`, and names that aren't UTF-8 under a glob

In `enforce` mode `ls -d ~+ ~root` and `ls *` beside a file whose name isn't UTF-8 were refused, though both are
allowed and predicted. A static word that starts with `~+`, `~-` or `~user` now covers the directory Bash expands it
to, and an argument that isn't UTF-8 is covered by a word only known at run time (a glob, a variable), as long as no
text of the analysis holds a U+FFFD of its own.

### git push and fetch take the options the repository's config keeps

With `fs`, a remote's `mirror` or a `+` push refspec in `.git/config` makes `git push` `--mirror` or `--force`, and
`fetch.prune` or a `+` refspec into local branches makes `git fetch` `--force`, so `recommended` denies or asks as it
does on the command line.

### A variable's name across a line continuation in an assignment's value

`x=$z\`, a newline and `s` stores `$zs`; the analysis read `$z` and the text `s` in assignments, `declare`, `export`,
`local`, `alias` and `[[ -v ]]`, so `zs=rm z=l` then `x=$z\`⏎`s; $x -rf ~` was allowed as `ls -rf ~`. And `$'\c'`
before a character past ASCII is only known at run time: Bash reads it by its first byte.

### More variables named like a secret

A variable with a word `PASS`, `DSN` or `JWT` (`DB_PASS`, `SENTRY_DSN`), or ending in `KEY_BASE64`, `KEY_B64`,
`DATABASE_URL`, `CONNECTION_STRING` or `WEBHOOK_URL`, is one that holds a credential: expanding it is `secrets:read`,
so `echo "$DATABASE_URL"` asks under `recommended`.

### A quoted `${…}` that may be several words, secret globs with `**`, ranges and backups, and GLOBIGNORE

`find . -name "x${u:-${a[@]}}"` with `a=(q -exec …)` was read as one word: a quoted expansion through `!` or holding an
`@` (`"${!r}"`, `"${!prefix@}"`, `"${1+$@}"`) may now be several. A glob reads a secret when `**` stands for no
directory (`.a*/**/credentials`), when a range holds more than its bounds' case (`id[A-z]rsa`), when it may match a
backup (`id_rsa.*`, `.aws/credentials.bak`), and, with `fs`, when its listing shows it matching one (`cat *` beside
`id_rsa`). Setting GLOBIGNORE is sensitive, since emptying it leaves dotglob on; a temporary assignment's value no
longer takes the variable's case attribute; and a `'$'` in a quoted `${…}` no longer hides a substitution after it.

### The tracer covers a tilde Bash expands, and dash as a wrapper's shell

`covers` took `~/x` only as that text, so `ls ~` and `cat ~/f` were refused in `enforce` mode: a word with a tilde
now covers what Bash expands it to, under the run's home. `SHELL=/bin/dash flock lk -c true` ran a shell the analysis
had walked, and the tracer refused it.

### More secret reads: a lost working directory, implicit paths, links, tests stepped through

`cd ~/.aws; cat credentials` (the `cd` may fail, so the directory isn't known), `cd ~ && grep -rn password` and
`rg token` with no path, `cp -a .env x`, `cat awsdir/*` through a symlinked directory, `ps -auxe` (procps' BSD
fallback), `shopt -s dotglob; cat ~/*`, `cat ~/.netrc.bak` and `jq -n '$ ENV'` were allowed while printing a secret.
So was a loop recovering a secret one character at a time with `[[ $TOKEN == "$p$c"* ]]`, `case` or `[ "$T" = "$g" ]`.

### A locale that isn't UTF-8 changes how Bash reads code

Bash reads code a character at a time in the locale it's in. In BIG5, Shift JIS or GBK a character's second byte may
be a backslash, so after `LC_ALL=zh_TW.BIG5`, a string such as `"両\"; cmd; #"` ends at the first quote and `cmd` runs,
where the parser read one string. Setting `LC_ALL`, `LC_CTYPE` or `LANG` to anything but the C locale or a UTF-8 one
is now a `sensitive-variable` finding, and so is setting `LOCPATH`, which names where locales are loaded from.
`LC_ALL=C sort` and `LANG=en_US.UTF-8` are as before.

### Writes into a git directory that isn't named `.git`

`recommended` asks about a write inside a `.git`, by its name. A repository whose `.git` is a file
(`gitdir: store/repo.git`), a linked worktree's directory, and a bare repository in the project keep the same config
and hooks under another name, so `echo … > store/repo.git/hooks/pre-commit` and `… >> store/repo.git/config` were
allowed, and the next `git status` ran what they held. With `fs`, a write is now an `exec-config` finding when it lands

- in a directory, up to six above the file, that holds a `HEAD` as a git directory's reads;
- in a file the repository's config includes (`include.path = ../gitconfig.local`);
- in the directory `.git/hooks` is a link to.

A filesystem that doesn't say whether a `HEAD` is there is an `unknown-file` finding: a `snapshot` of the project
needs the answer (`null`) for the directories written in, which `checkAsync` asks for. Reading the config of a git
directory a `.git` file names (`cat store/repo.git/config` with a token in a remote's URL) is a secret read now, as
in `.git/config`.

### A case attribute taken away through a nameref

`declare -u x; declare -n r=x; declare +u r; x=-c; git $x core.fsmonitor=… status` was read as `git -C …`: the
`+u` goes to `x`, which the analysis kept upper-casing. An attribute taken away from a name that may be a nameref
(`+u`, `+l`, `+c`, `+i`) is now a finding, as one given to it already was.

### git commit, tag, merge and cherry-pick read their options as git 2.54 does

`git commit --trailer -m a` and `git tag -a --format -m v1` open the editor (the option takes `-m`), and `git commit
--trailer --no-verify` runs the hooks; options git takes a value for are now known, and one the spec doesn't know may
take the next word. `tag.gpgSign` makes a tag with no message open the editor. `git fetch --prune` prunes by the
config's refspecs, and `--multiple` reads each remote's. `git ls-remote` with no remote prints its URL. cherry-pick's
and revert's `-s` is `--signoff`.

### A here-document read where a line ends inside `[[ … ]]` or an array

Bash reads a waiting here-document's body at the first line break, also one inside `[[ … ]]` or an array's list; the
parser read it after the `]]` or the `)`. In

```sh
cat <<! ; [[ -n x ||
!
-n y ]]
touch q
!
```

the body is empty to Bash and `touch q` runs, where the analysis took it as the body's text and allowed the script.
Such a line is now a `parse-error` finding. A test or an array closed on the line the here-document opens is as before.

### A `)` inside `${…}` in an extglob group hid the rest of the line

Bash ends an extglob group (`@(…)`, `!(…)`, `+(…)`, `*(…)`, `?(…)`) at the `)` that balances it, also one inside a
`${…}`; the parser read on to the `}`. So in

```sh
[[ a == @(${x:-)} ]] ; rm -rf ~ #) ]]
```

Bash runs `rm -rf ~`, which the analysis took into the pattern, and the line was allowed with no command known. The
same after `shopt -s extglob` outside a test. A `)` inside `${…}` or backquotes after an extglob opening is now a
`parse-error` finding.

### `recommended` asks about `.vscode/tasks.json` and `.vscode/settings.json`

A task with `"runOn": "folderOpen"` runs when the folder is opened in VS Code, and the settings name programs the
editor starts, so writing either is like writing the agent's own settings. `recommended` now asks about writes to
`.vscode/tasks.json` and `.vscode/settings.json`, in the project or a package under it, and about a directory put where
`.vscode` is. Other files there (`extensions.json`, `launch.json`) are written as before.

### An extglob group read as Bash reads it

The check for a `)` inside `${…}` in an extglob group looked for one with no `}` before it. A quoted, escaped or nested
`}` got past it (`[[ a == @(${x:-'}')} ]] ; cmd #) ]]`), and so did a line break. A substitution in a group did too:
Bash counts its parentheses without reading it as code, so the `)` of a `case` pattern in
`@($(case a in a) echo b;; esac)` ends the group, and what follows runs. Each group is now read as Bash reads it,
minding only quotes, backslashes and backquotes, and one that holds an expansion other than a plain `${name}`, a
backquote or a line break is a `parse-error` finding. `@(${a}|$b)`, `!(*.md)` and `+([0-9])` are as before.

### `git checkout WORD` as a path, pathspec files, `cat-file --batch`, and `git add -f` of a directory

- `git checkout README.md` restores the file over uncommitted changes. Without `fs`, a single word that ends as a file
  name does (`README.md`, `src/main.ts`) is now read as a path that may be restored, as `recommended` asks about. With
  `fs`, a word named as a file of the git directory is (`config`, `index`, `description`) is a ref only when that file
  holds one, and a remote's branch counts as one only while git guesses (`--no-guess`, `checkout.guess`).
- `--pathspec-from-file` is an option of `git add`, `reset`, `rm` and `stash push` too: the file is a read, by where it
  really is and what it holds, since git prints its lines in the error.
- `git cat-file --batch` and `--batch-command` print objects named at run time (`secrets:read`).
- With `fs`, `git add -f` of a directory (or `-fA`) that holds a file named as a secret is a secret read: it's in the
  index after, where `git diff --cached` prints it.
- Unsetting a variable Bash computes (`unset SECONDS`, `local LINENO`) is a `dynamic-arithmetic` finding, not a
  `sensitive-variable` one: what arithmetic evaluates after is code the analysis may not see.

### The git directory behind a write or a read, found as git finds it

The checks on writes that land where git reads config and hooks, and on reads of a config that holds a credential,
looked for the repository in fewer places than git does. Each of these was an allow after which git ran the file
written, or a read that printed a token:

- A `.git` file is read as git reads it: `gitdir: ~/r.git` names a directory called `~`, and blanks around the path
  are part of it.
- A `.git` git rejects (a `HEAD` with no `objects` or `refs`) is passed on the way up, and the search no longer stops
  32 directories up.
- A bare repository is one: the working directory or one above it that holds a `HEAD`, with the files its config
  includes at any depth.
- A submodule's git directory (`.git/modules/…`), whose config and hooks a `git status` in the superproject reads,
  when the filesystem lists directories.
- An include whose name has a `$` in it, which git reads as written.
- Under a working directory that is a symlink to the repository, a glob or a recursive read that reaches an included
  config (`cat *.cfg`, `rg url`).
- A config named from a directory only known at run time: `cat "$(git rev-parse --show-toplevel)/.git/config"`.

### A name only known at run time is judged by the end Bash leaves it

`cat "${NETRC:-${HOME}/.netrc}"`, `cat ${u:-.env x}a.txt`, `cat $((1))$(cat f)` and `cat "$d/gh/hosts.yml"` were
allowed. The known end of such a name is now read from the parsed word: nested and quoted braces end no expansion, an
unquoted expansion that may split leaves nothing known, arithmetic no longer hides the rest of the word, and a known end
may be a credentials file's under any directory. `cat $name.ts` and `cat "$d/config"` now ask.

### cargo's `RUSTFMT`, rustup's variables, and a dry run of `cargo add --git`

`RUSTFMT=/tmp/x cargo fmt` was allowed, and cargo fmt runs the program `RUSTFMT` names. It's now a sensitive variable,
as are `CARGO`, every `RUSTC_*` and every `RUSTUP_*` (`RUSTUP_DIST_SERVER`, from where rustup fetches a toolchain).

`cargo add --dry-run --git URL` was read as only reading from the project's own hosts, but it fetches from the URL it's
given: a dry run with `--git` or `--registry` keeps `network`.

### Rules on a program's first operands, writes behind a word that may be an option, and the work tree git is given

- A rule's subcommands (`deny('docker run')`, `ask('make install')`) never matched a program whose spec has none, so
  `docker run x` was allowed. They now match its first operands, and a deny or ask rule may match them further on.
- `deny({ writes: ['/etc/**'] })` denied `curl -o /etc/x` and allowed `curl $o /etc/x`: where a word may be an option, a
  deny or ask rule on `writes` or `outputs` may match any word of a program that has an option naming a file it writes.
- An allow rule on paths no longer matches one Windows reads as another (`cp x 'src\..\..\y'` under `src/**`).
- `git --work-tree=.git/hooks switch main` writes the branch's files there: the work tree a writing git command is given
  is a write. `git submodule foreach CMD` walks CMD as the shell code it is (and has `exec:arbitrary`, for the
  variables git sets), so a rule on `git push` or `rm` sees it.
- `terraform init -backend-config=FILE` with a file outside the project (`..`, an absolute path, HOME) has `network`.
- `tar -xf` has `fs:write` as `tar xf` does; `rsync --delete`, `tar --remove-files` and `--recursive-unlink` have
  `fs:delete`.

### A dashed value after a long option cut short, a colon in a git revision's commit, and `environ` from under `/proc`

- `touch ./-r && touch --ref -r ~/.bashrc` was allowed with no write: the word after a long option matched by its start
  was read again as an option, which took the real operand as its value. That word is now kept as an operand as it is.
- `git show 'HEAD^{/feat:}:.env'` and `git show 'HEAD@{10:00}:.env'` printed a secret unseen: the path was taken after
  the revision's first colon, which was the commit's own. The path after any colon is checked.
- `cd /proc/thread-self && cat ../../environ` (and `cd /proc/net && tr … < ../environ`) read a process's environment
  with no `fs`: from a directory under `/proc` or `/dev`, a file named `environ` is the environment.

### find's `-exec` ends at a word only known at run time, `-newerXY` takes its argument, and `flock -c` runs `$SHELL`

A quoted word only known at run time may be the `;` (or the `{}` before a `+`) that ends find's `-exec`:
`find . -exec true "$(printf ';')" -exec rm -rf / \;` was allowed, and is now denied. `-newermm FILE` and the other
`-newerXY` spellings take an argument, and `-ok` and `-okdir` run on past `{} +` to `;`, as find reads them.
`flock -c` and `script -c` run their code with `$SHELL` when the environment passes one: anything but a system `sh`,
`bash` or `dash` is now a finding. The tracer reads procps-ng watch 4's `sh -c -- CODE`.

### A credentials file named under a descriptor, a process's directory, or `./`

- `cat /dev/fd/3/credentials 3< ~/.aws` printed the credentials with no `secrets:read`, as did `/dev/stdin/credentials <
  ~/.aws`, `/proc/self/fd/10/credentials` and `cd ~/.aws; cat /proc/self/cwd/credentials`: the kernel reads what follows
  from the directory the descriptor is open on, or the process is in. What follows is now read as a name in a directory
  only known at run time, and a secret directory opened on a descriptor is a secret read (`grep -r . /dev/fd/3 3<
  ~/.aws`).
- In a directory only known at run time, `cat credentials` asked and `cat ./credentials`, `cat x/../credentials` and
  `cat ../credentials` didn't. `.` and `..` are folded first.

### Build tools writing and loading outside the project

`tsc a.ts` with no `--outDir` emits beside what the file imports, wherever it is; `bun build`'s `--entry-naming`,
`--chunk-naming` and `--asset-naming` may lead out of the output directory, and `--asset` reads a file; ESLint's
`-o=x` is `-o x` (optionator drops the `=`), and `--print-config FILE` and prettier's `--file-info FILE` load the
configuration beside that file. gcc's `COMPILER_PATH`, `GCC_EXEC_PREFIX`, `LIBRARY_PATH` and include paths, bun's
`BUN_RUNTIME_TRANSPILER_CACHE_PATH` and Node's `NODE_COMPILE_CACHE`, `NODE_V8_COVERAGE` and `NODE_REDIRECT_WARNINGS` are
sensitive.

### `/dev/stdout` after a copy of a descriptor `{fd}<` opened

`{ echo x >> /dev/stdout; } {fd}<.git/config >&10` was allowed with no write: `{fd}<` opens the file on descriptor 10,
`>&10` puts the output there, and Linux opens `/dev/stdout` again as that file, for writing. A write to `/dev/stdout`
or `/dev/stderr` is now to a file only known at run time when the script has a `{name}<` redirection or copies any
descriptor but 0, 1 and 2 (`>&10`, `>&"10"`, `>&$fd`), as it already was for `>&3` to `>&9`.

### Git's `:(optional)` hooks path, a NUL in its config, OpenSSL's variables and pnpm's shell emulator

A `core.hooksPath` that starts with `:(optional)` is a hooks directory the analysis doesn't place (an `exec-config`
finding), where it was read as a directory of that name and the hooks git ran weren't followed. A config value ends at
a NUL, as git reads it. `OPENSSL_CONF`, `OPENSSL_MODULES` and `OPENSSL_ENGINES` load code into anything that links
OpenSSL (`git fetch` over ssh, node), and are `sensitive-variable` findings, as are `SSL_CERT_FILE`, `SSL_CERT_DIR`,
`CURL_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`, `NODE_TLS_REJECT_UNAUTHORIZED`, `COREPACK_*`, `BUN_CONFIG_*` and
`BUN_INSTALL*`. With pnpm's `shell-emulator` (`shellEmulator`) set, scripts run in a shell that reads them differently,
so they're `exec:arbitrary`.

### gawk's `/inet` files are `network`, and `/dev/fd/../environ` is the environment

gawk opens a socket for a file named `/inet/tcp/0/host/port`, an input file on its command line included, even under
`--sandbox`: `awk 1 /inet/tcp/0/example.com/80` now has `network`, and so has an operand only known at run time that
may be such a name. `/dev/fd` is a link to the process's own `/proc` directory, so `cat /dev/fd/../environ` reads the
environment (`secrets:read`). find's starting points go on past a `)` or a `,`, which find takes as paths among them:
`find . ')' /etc -delete` names `/etc`.

### Node's `realpathSync` misplaces a link whose target holds `..`

The README passed Node's `realpathSync` as `fs.realpath`. It folds a `..` in a link's target before following the links
before it: with `out -> ../outside` and `lk -> out/../real`, it answers `<project>/real` where the kernel goes to
`<project>/../real`. `echo x > lk/f`, `cp a lk/f` and `cat` of a link to a key were allowed, placed in the project. The
README and THREAT_MODEL now say to pass `realpathSync.native` (or `fs.promises.realpath`), and `bash-gate/trace` uses
it. If you copied the README's filesystem, change that line.

### Rules match options by any spelling, effects of programs with no spec, and what's more than they name

A deny or ask rule's option matches the program's own where the command has one of that name (`deny('git', { options:
['-C'] })` denied `git -C x status` but allowed `git -C x commit`), any of its names where the spec doesn't know it there
(`npm ls -g`), and one dash or two (`terraform apply -auto-approve`); terraform's `-chdir` is an option now. An
`effects` or `outputs` rule only may match a program with no spec, as `writes` already did; a rule on `exec:file` or
`exec:project` matches `exec:arbitrary`, and one on `network:read` matches `network`. An unknown first word may be a
command for npm, cargo and gh as for git, a program found where the analysis can't say is no system program, and
program names fold their compatibility forms (`ſsh`). `recommended` guards `~/go` and the conda, perl and scoop
directories on PATH, and `terraform -install-autocomplete` writes the shell's startup files.

### Write rules match the spellings Windows and macOS take for the same file

A rule that may match a path (`ask` and `deny`) now ignores case in the glob as well as in the path (`~/library/launchagents`), and
tries the path as Windows names the file: `\` as `/`, a name without the dots, spaces or NTFS stream it ends in
(`.git./config`, `.git ::$INDEX_ALLOCATION`, `.mcp.json.`), and a drive letter (`C:/Users/u/.bashrc`) as a path that
may be anywhere. `matchRule` reads a first word git doesn't know as a command that may be any, since it may be an alias:
`deny('git push')` may match `git p --force`.

### cargo's and rustup's configuration above the project

`cargo check` was allowed as the project's own code while a `.cargo/config.toml` in a directory above ran its
`rustc-wrapper`, a `rust-toolchain.toml` above named the cargo rustup runs, or a workspace root above brought its
members, patches and target directory. With `fs`, a cargo command has `exec:file` when a directory above where the
script starts holds a `.cargo/config.toml` or `config`, a `rust-toolchain` or `rust-toolchain.toml`, or a `Cargo.toml`
with a `[workspace]`, or when the project's manifest names its workspace root. `$CARGO_HOME`'s config under HOME is the
user's own. A harness started inside a workspace member asks for each cargo command: start it at the workspace root.

### Long options by their start, and column, unexpand, strings, uniq, ps, mv and xxd as the programs read them

- `column --table .env` and `unexpand --f .env` printed the file with no read: `--table` and `--first-only` weren't in
  the specs, so each was taken for the start of an option that takes a value. Both specs now have every option, and
  for any program a long option matched by its start no longer hides the word after it: that word is its value and an
  operand too.
- `strings @list` reads the files `list` names: a read only known at run time.
- `uniq +99999999999999999999 out` writes `out`: a `+N` past `SIZE_MAX` is a file, not the old `-s N`. `_POSIX2_VERSION`,
  under which `+3` is a file too, is a sensitive variable.
- `ps e1234`, `ps ep1234` and `ps -p 1234 -oargs e` show a process's environment (`secrets:read`), as does `ps -e`
  under `PS_PERSONALITY=bsd` or `CMD_ENV=bsd`, now sensitive variables.
- `mv` and `cp` list the numbered backup (`b.~1~`) they may write, and `~` for a suffix with a `/`.
- `xxd -ps .env out` reads `.env` and writes `out`: xxd reads `-ps` as one option, not `-p -s`.

### `cp`, `mv` and `ln` with `-S` alone write a backup, and `ln` with one operand writes here

`cp -S .json e package && npm test` replaced `package.json` with no write recorded: `-S` alone makes a backup. `ln` with
one operand makes its link in the working directory, where the analysis had the operand itself.

### Everyday awk and sed scripts that asked

- awk: a `|` in a regular expression or a string (`awk '/foo|bar/' f`, `FS="|"`), an `@` in a string, and a `>` that
  compares in another statement than a `print`, or inside its parentheses, no longer count as a pipe, a call by name or
  a file written. Strings and regular expressions are left out of the search where every awk ends them alike; where
  they may not (a `/` after `)`, `++` or `--`, a `/` in a bracket expression), the text is searched as written, as
  before.
- sed: a delimiter inside a bracket expression is followed (`sed 's/[^/]*$//' f`): a sed that ends the expression there
  is left with an unclosed `[`, and runs nothing. The text of `a`, `i` and `c` is followed to the end of its line, and
  on while a line ends in one backslash (`sed '1i header' f`); what's after it is read as commands.

### Writes a spec didn't name: under `-C`, `git clone` and `init`, `gawk -i inplace`, `curl -O` and `wget`

For policies with rules on `writes` or on `fs:write` and `fs:delete`:

- A path a program is given after it changes directory (`git -C ../x config --file f`, `git -C ../w archive -o x.tar`,
  `bun build --cwd ../x --outdir o`) was placed against where the script runs. It's now placed where the program is,
  and only known at run time when that directory is. `--git-dir` is a write for a git command that writes.
- `git clone URL DIR` writes `DIR` (or the directory named after the repository), `git init DIR` writes `DIR` (`.git`
  with none), and `--separate-git-dir` is a write for both.
- A git command the spec doesn't have (`git bundle create`, `checkout-index --prefix`, `pack-objects`) may match a
  deny or ask rule on `writes`, `outputs` or `effects`, as a program with no spec does.
- `git branch -d` and `git tag -d` have `fs:delete`, and making, moving or copying one `fs:write`.
- `gawk -i inplace` writes the files it's given; `curl -O` and `wget` write a file named as the URL's last part is.
- `cargo login` has `fs:write`, and `cargo logout` `fs:delete` too.

### A directory read whole is a secret read when its listing holds one

With `fs`, `grep -r x .`, `rg` (hidden names with `--hidden`, `-uu` or a `-g` glob that picks them), `diff -r` and `git
grep --no-index` are `secrets:read` where the directory's listing, past `node_modules`, holds a `.env` or another secret
file, or a git config (in `.git`, its submodules and worktrees) that holds a credential.

### bun's rewrite of `npm run` in scripts, and a symlinked `.git/HEAD`

bun runs a script with `npm run x` (also `yarn run`, `pnpm run`, `npx`) as `bun run x`, which runs a file or a command
from PATH: both texts are walked. A `.git` whose `HEAD` is a symlink may not be the repository git takes, so the ones
above it are followed too.

### A `$` a brace puts before a quote stays a `$`

`{$,}'s'` is `$s s` to Bash, as `$'…'` is read before braces expand; the analysis read `s s`. A `$$` there is still
the shell's PID (`{$$,}'s'`).

### A secret put in the index or a stash, and scripts in bun's own shell

`git add -f .env && git diff --cached` printed an ignored `.env`, and so did `git stash -a && git stash show -p
--only-untracked`, each allowed by `recommended`. A `git add` whose pathspec names or may match a secret file is now
`secrets:read`, as is `git stash` with `-u`/`--include-untracked` or `-a`/`--all`: `recommended` asks about `git add
.env`. `git add -A` and `git add -f .` name no file and stay as they were.

`bun run --shell=bun <script>` runs the script in bun's own shell, which the analysis doesn't walk: it was allowed where
the same script walked as sh asked. It's now `exec:arbitrary`. A script run with no `--shell` is still read as sh.

### bun's parallel scripts, paths before scripts, bunfig preloads, and the git `--changed` runs

`bun run --sequential lint b` ran the script `b` unseen, read as an argument to `lint`: `--parallel` and `--sequential`
now run each name or glob as a script, and pnpm a `/regex/` every script it matches. `bun run ../c.ts` runs the file
before a script of that name, and `bun run -` its input. A `bunfig.toml` `preload` (or `[test]` `root`) leading out of
the project is `exec:file`. `bun test --changed` and `bun fmt --staged|--changed` run git, whose config is followed.
bun's rewrite of `pnpm dlx` to `bun x` is walked, and `git read-tree`, `checkout-index` and `merge-file` rewrite the
work tree.

### A `$` in braces joined to a name across a line, and `SECONDS` as an integer

- `s=.env; cat {$\` followed on the next line by `,}s` read `.env` unseen: Bash joins the lines, and the braces then
  make `$s`. A `$` before a line continuation inside a word with braces is now a finding, as it is elsewhere.
- `export SECONDS; SECONDS='a[$(…)]'` ran the substitution unseen: `SECONDS` has the integer attribute, and what it's
  assigned is evaluated once a builtin has named it (`export`, `declare`, `local`, `SECONDS=1 true`). Its assignments
  are now read as an integer's may be.

### Secrets read from the directory a `cd` left, and through `..` from a symlinked one

Each of these was an allow that printed a secret:

- After a `cd` that may fail, the shell may still be where it was: `cd nope; cat notes`, with `notes` a symlink to
  `.env` there, and `cd /tmp; cat mykey` from `~/.ssh`, with no filesystem at all. The directory a `cd` leaves is now
  one of those a later read is judged from.
- A directory a `cd` names by a pattern (`cd */; cat notes`) is each one the listings show it matches, and one reached
  by a relative `cd` from a directory that isn't known (`cd a; cd b; cat notes`) is judged by the filesystem too.
- From a working directory that is a symlink to a repository's subdirectory, `cat ~+/../tok.cfg`,
  `cat "$PWD/../tok.cfg"`, `cat ../*.cfg` and `grep -r url ..` read a config git includes that holds a credential: a
  `..` leads up from where the symlink does, for `~+`, a pattern and a directory read whole as for a plain name.
- A pattern into what `tar` extracted (`tar -xf a.tar -C out; cat out/*`) reads secrets: what the archive holds isn't
  known. `tar -x` itself asks under `recommended`, as before.

### `bash -c - 'code'` runs the code after the dash, and a traced script can't stop its tracer

A lone `-` ends a shell's options, so `bash -c - 'rm -rf /'` and `sh -ec - '…'` run the word after it: the analysis
took the dash for the code and reported a program named `-`. `bash-gate/trace` now starts the supervisor in a session of
its own, so a script that stops its process group (`kill -STOP 0`, `suspend -f`) no longer stops the caller, whose
`timeout` ends the run.

### `INPUTRC` changes what runs

`INPUTRC=~/.ssh/id_rsa read -e x` printed the key line by line in readline's errors, and a startup file with a key
bound to a macro ran a command at the first keystroke (`INPUTRC=p.rc read -e x`), both on a terminal. Setting
`INPUTRC` is now a `sensitive-variable` finding, as setting `HISTFILE` or `BASH_ENV` is.

### grep and rg: what they search, by a pattern, a loop, and options that take a value

- A recursive read of a directory named by a pattern or by a loop's variable wasn't checked as one: `for d in ~/.ssh
  ~/.aws; do grep -r x "$d"; done` and `grep -r x ~/.c*` were allowed, and with a filesystem so were `grep -r x *` and
  `for d in */; do grep -r x "$d"; done` beside a directory holding `.env`.
- An option the spec didn't know, with its value as the next word, left grep's and rg's own default out: `cd ~ && grep
  -r --binary-files text x` searched the home directory with no directory reported. The same for an option cut short
  (`--regex x`, `--max 1 x`). With any such option the working directory counts as searched, and the specs gain grep's
  `-d`, `-D`, `--binary-files`, `--label`, `--group-separator`, `--exclude-from` and rg's `-r`, `-E`, `--sort`,
  `--engine`, `--ignore-file`, `--type-add` and the separators.
- `grep -r --exclude=x --include='*.md'` reads every file neither names, as grep takes the first of them as the rule:
  with an `--exclude` given, `--include` no longer narrows what is read.
- With a filesystem: rg's `.ignore`, `.rgignore` or `.gitignore` as a link to a secret (rg prints each line it can't
  read as a glob), a worktree's excludes (in the main repository's `info/exclude`), and git's global excludes under
  `XDG_CONFIG_HOME` when the environment given has it.

### git's `--config-env` takes its value from the variable, and `-c key` alone is true

`true='touch x' git --config-env=core.fsmonitor=true status` ran the variable's value, read as the harmless `true`; a
`--config-env` value is now only known at run time. `git -c remote.origin.mirror push` pushes as a mirror and is denied.

### Tokens kept in git's config are secrets

`git config --list` (`--name-only` too), `git remote -v`, `git remote get-url`, `git ls-remote --get-url`, `git var -l`,
a ref format's `%(push:remotename)`, and reading a git config (`cat .git/config`, `.git/modules/*/config`, `.gitmodules`,
what the config includes or where `~/.gitconfig` really is, `cat .git/conf*`) print a token kept in a remote's URL, an
`extraheader` (actions/checkout's) or a `url.<token URL>.insteadOf`. With `fs` they're `secrets:read` where the config
holds one; without it, those that print every entry are.

### A substitution after an assignment on the same command

Bash makes each assignment before it expands the next, so in `c=ls; c=rm x=$($c -f victim)` the substitution runs
`rm`. The analysis walked every substitution of a command with the values from before it, reported `ls`, and allowed
the line. The same for `f=notes.txt; f=.env x=$(cat $f)`, which read the secret, for assignments before a command
(`c=rm x=$(…) true`), and for the here-string or here-document of a command that only assigns. Those substitutions are
walked again with the earlier assignments made; what they would have run with the old values is still reported too.

### Arithmetic reads the variables Bash sets itself

`: 'a[$(rm -rf /)]'; (( _ ))` was allowed: arithmetic took `_`, `BASH_REMATCH`, `OSTYPE`, `TERM` and the other variables
Bash sets as unset, where it evaluates their values, subscripts and all. They're now only known at run time, but for
those Bash keeps numbers (`OPTIND`, `SHLVL`).

### `alias` with an option in code `sh` runs

dash defines `alias -x echo='touch m'` after it reports `-x`, where Bash refuses it: `watch` running such code ran
`touch` unseen. In code handed to `sh`, `alias` or `unalias` with an option is now a finding.

### `bash-gate/trace`: what dash starts, and a search with no `PATH`

- `dash -c 'ls'` had its `ls` refused in `enforce` mode: the tracer saw through dash as it does `bash` and `sh`, and the
  coverage check didn't, so dash's children were matched against the wrong predictions. Both now see through it.
- `env -i ls`, `env -u PATH ls` and `command -p ls` were refused where the run's `PATH` has no `/bin` (Fedora's
  `/usr/local/bin:/usr/bin`): with no `PATH`, glibc and Bash search `/bin:/usr/bin`. A file found in one of those is
  accepted when it is the same file as one in a directory of the run's `PATH`.

### Arithmetic on a value given the integer attribute later, on a computed variable made ordinary, and in a quoted list's subscripts

Four ways a substitution ran unseen, each allowed:

- `y='a[$(cmd)]'; declare -i y; : $((y))` (and `y=y`, `${a[y]}`): the attribute leaves the value as it is, and
  arithmetic evaluates it. Such a variable is no longer taken for a number.
- `unset SECONDS; SECONDS='a[$(cmd)]'; : $((SECONDS))`, and `local LINENO=…`: unset or made local, a variable Bash
  computes is an ordinary one. Both are findings. `BASH_MONOSECONDS`, which Bash 5.2 doesn't compute, is read as any
  variable.
- `x='b[$(cmd)]'; declare -a 'a=([x]=1)'`: a quoted list's `[x]=` is arithmetic, and is now walked.
- `alias -p name=value` with no alias defined defines nothing in Bash 5.2: the alias is one that may be defined.

### `time` after a pipe and a line break in an alias, and a word joined across a line

An alias whose text starts a new line right after a `|` (`echo d | c`, with `c` a newline then `time -o file cmd`) ran
`time` as a program, which writes its output file, where the analysis read the reserved word. A word the parser ends at
a backslash and newline (`<(sort y)\` then `x`, one word to Bash) is now a `parse-error` finding.

### awk: a `/` after `case`, `length` or `getline`, and mawk's blanks

Awks disagree on a `/` in three more places, and the reader took one side: after `case`, a keyword to gawk but a
variable to mawk, to `gawk --posix` and in a namespace (`foo::case /2; system("…"); z = 1/ 1`); after `length` with no
parentheses, an operand to gawk and not to mawk; and after a vertical tab or a form feed, which mawk skips as blanks.
Each hid a `system` call, a redirect or `ENVIRON` in what was taken for a regular expression or a string. A program
with a `/` after `case`, `length` or `getline`, with a character outside a string that isn't printable ASCII, or
with a `/` at a line's start inside parentheses, is now searched as written.

### Git: cherry-pick's output file, `--shallow-file`, dry-run pushes elsewhere, and push refspecs from `-c`

`git cherry-pick` and `git revert` take the log's `--output=<file>`, which they empty: it's a write. `git
--shallow-file <file>` prints the file's first line in its error, so it's a read. `git push -n` to a URL, a path, or a
remote that `-c` config may place keeps `network`: a dry run still reaches the repository and runs its receive-pack.
`git -c remote.origin.mirror=true push` and `-c remote.origin.push=+main` are read as `--mirror` and a forced refspec, so
`recommended` denies them as it does the options.

### unbash 6.0.5

The parser is now unbash 6.0.5, which reads operators and keywords joined across a backslash-newline as Bash does, and
no longer reports a process substitution after `&>` or `&>>` as a parse error. No verdict moved in the tests: a
continuation between two operator characters still asks.

### More of npm's, pnpm's and bun's config is read before a script is walked

A `.npmrc` key spelled with `${VAR?}` (`script-${X?}shell`), one that reads config from elsewhere (`userconfig`,
`globalconfig`), `node-options` that may load code, a `pnpm-workspace.yaml` key spelled in a YAML escape or its
`nodeOptions`, and a `bunfig.toml` `[run] shell` other than `"system"` were all allowed with the scripts walked as `sh`.
`npm start` with no start script now runs `node server.js`, as npm before 12 and pnpm do.

### More of the directories a `cd` may have reached

A relative read is checked in the directories a `cd` named once the working directory is no longer known, and several
ways of naming one were missed: a relative `cd` from a directory already unknown (`cd ~; cd .ssh; cat mykey`), a
pattern (`cd ~/.ss?`), `cd -` with `OLDPWD` set, a variable's name under `cdable_vars`, and a directory put on the stack
with `pushd -n` and gone to with `popd`. Each is remembered now; past 32 directories the shell may be anywhere, and a
relative read asks.

### `$'…'` with `\c`, characters past ASCII, and a tilde after a quoted `:` read as Bash reads them

In `$'…'`, `\c` takes the backslash after it as its character, so `$'\c\x{41}'` is a control character and `x{41}`,
not `x41`. A `\u` or `\U` past ASCII is only known at run time, since whether Bash writes the character or the escape's
own text (`é`) isn't settled by the locale alone, and so are bytes that aren't UTF-8 (`$'\xff'`), which Bash
passes as they are. A word shaped like an assignment expands a tilde after any unquoted `:`, whatever comes before it:
`echo a='q':~/b` and `echo a="$x":~` now count as only known at run time, as `echo a=x:~/b` already did.

### bun's scripts are read as Bash too, `time` in code dash runs, and git's `tar.<format>.command`

bun runs package scripts with `bash -c` where bash is on PATH, which expands no alias and finds a function before a
special builtin: `"eval() { git push --force origin main; }; eval echo ok"` was allowed. They're now walked both ways.
`time` in code `sh` runs is a finding (dash runs the program, which writes its `-o` file), and `tar.<format>.command`
is code git runs for `git archive`. The tracer reads a wrapper's `-c` only right after its file (`flock f -c CODE`).

### pnpm installs before it runs where nothing is installed

With `fs`, `pnpm test`, `pnpm run` and `pnpm exec` have `network` and `fs:write` where there's no
`node_modules/.modules.yaml`, as pnpm 11 installs first, and the project's install scripts are walked.

### `declare` with a subscript in a word only known at run time

`declare "a[$x]=1"` expands the subscript, so code in `$x` runs. The analysis checked the subscript only in a word it
knew whole. A subscript that goes on into a run-time value is now a `dynamic-script` finding, and one written before a
run-time value (`declare "a[\$(ls)]=$x"`) is walked as code. Both commands asked before, for the word itself, so no
verdict moves from allow.

### A line continuation inside quotes in backquotes

Bash joins a backquoted body's continued lines before it reads anything in it, quotes included: `` `ls 'r\`` and a
newline then `` s'` `` runs `ls rs`. The analysis read the quoted text with the line break in it.

### eval's redirections are opened, and its code runs with them

`eval 'echo x' > .git/hooks/pre-commit`, `eval > ~/.bashrc` and `eval cat < .env` were allowed with no write or read:
the redirections on `eval` were dropped. They're now opened as a group's are, with no code or empty code too, and the
commands in its code write and read them.

### Read an alias's text word by word, as Bash's parser does

An alias's text is now read as Bash 5.2 reads it: as input of its own, with the extra space Bash reads once at the end
of a text, a word looked up after a blank-ending text only by how the outermost text ending there ends, a quoted word
never looked up and the next one still, a `&>` target looked up, and an alias whose text is still being read left alone
only while it is. `alias v=q q='env '` then `v cat .env` was read as `echo .env` with `alias cat=echo`, where Bash runs
`env cat .env`. Text this can't follow (a comment that runs on past the command, `case`, `((`, a blank-ending text whose
lookup reaches the next command on the line) is an `unknown-alias` finding.

### Secrets the filesystem shows, after a `cd` that may fail and in a directory just copied

With a filesystem given, two reads of a secret went unreported:

- After a `cd` that may fail (`cd src; …`, `cd src || exit; …`, `pushd src; …`) the working directory isn't known, and
  no listing was read and no symlink followed, even for an absolute path: `cd src; cat ../config/*` beside
  `config/secrets.yml`, `cd docs; cat notes` with `notes` a link to `.env`. Each read is now also judged from every
  directory the shell may be in, and from the root for a path that names its own.
- A glob into a directory the script had just copied or moved was matched against the listings from before, which
  show nothing there: `mv config cfg; cat cfg/*`, `cp -r config c2; cat c2/*`. A copy or a move (`cp`, `mv`, `rsync`,
  `install`, `ln`) of a directory that holds a secret by its listing, or whose listing isn't known, now marks what it
  writes, and a glob under that is `secrets:read`.

### A read-only variable keeps its value

After `readonly x` or `declare -r x`, a later assignment, `declare x=…`, `local x=…`, `export x=…` or `unset x` fails
and leaves `x` as it was: the analysis now reads `x` with the value it had when it became read-only, where it took the
new one. `x=rm; readonly x; declare x=echo; $x -rf /` is `rm`. The `sensitive-variable` finding stays.

### `covers` and `predicting` match words that may split without backtracking

Matching a process against an invocation with many words that may split (`cmd $x $x $x … Z`) tried every way to share
the process's arguments among them. With 11 such words and 40 arguments, an allowed script kept `bash-gate/trace` busy
past its `timeout`, with the traced processes held at their exec. The match is now one pass per word.

### A line continuation inside an operator

Bash takes a backslash and newline out before it reads an operator; the parser reads the operator first.

- `(` and `(` joined across a line are `((` to Bash: `echo='a[$(cat .env)]'` followed by a subshell written that way
  evaluated `echo` as arithmetic and ran the substitution, where the analysis saw a subshell running `echo`. The same
  for `$(` and `(`.
- `<<` and `-EOF` joined across a line are `<<-EOF`: the here-document ended at the indented `EOF`, and the lines
  after it ran as commands the analysis read as its body.
- A `$` joined to a name across a line in a here-document expanded that variable, a secret's too.

Each is now a `parse-error` finding, wherever in the code it is.

### `env` and `sudo` stop reading options at an assignment

`env A=1 -uX/y echo hi` runs the file `-uX/y`: GNU env's options end at the first word that isn't one, an assignment
included. The analysis read `-u` as an option and the command as `echo hi`, and allowed it.

### Variables of gawk, man, groff, gh, cargo and bun that run, read or write

Each was allowed set before a command `recommended` allows, and is now a sensitive variable:

- `GAWK_PERSIST_FILE`: gawk loads the functions and variables kept in the file, and writes it.
- `MANPATH`, `MANROFFOPT`, `MANROFFSEQ`, `MANSECT`, `MAN_*`, `GROFF_*` and `INFOPATH`: `git help` shows a page through
  man and groff, which may include any file (`.so`), run a command in unsafe mode (`-U`), or run another `troff`.
- `GH_TELEMETRY*`: the host gh reports to. `XDG_STATE_HOME`: where gh writes its state.
- `__CARGO_*`: cargo's fix mode connects to the hosts it names and runs its first word as the compiler.
- `BUN_JSC_*` and more of bun's (`BUN_TMPDIR`, `BUN_CRASH_REPORT_URL`, `BUN_TCC_OPTIONS`, …), ssh's `SSH_SK_HELPER` and
  `SSH_SK_PROVIDER`, the resolver's `LOCALDOMAIN`, `RES_OPTIONS` and `HOSTALIASES`, and Bash's `BASH_XTRACEFD`.

### `declare`'s temporary values, quoted lists and nested subscripts, and getopts' OPTARG

`X=rm; X=ls declare -gx X; $X -rf /` and `f() { X=ls declare -x X; }; X=rm; f; $X -rf /` were allowed, reading `ls`:
`-g` with no value keeps no temporary value, and a function's own `declare` makes a local that keeps nothing.
`declare -a 'B=($(rm -rf /))'` runs what the quoted list holds, process substitutions too (`'B=(a<(rm -rf /)b)'`), and `declare 'a[c[0]]=v'` (also before a command in an
alias's text) assigns an element. `getopts` sets OPTARG and OPTIND, through a nameref if either is one.

### Operands after an option, awk's words after its program, and more spellings of a cargo workspace

- `allow('docker ps')` allowed `docker -H ps run --privileged x`, which runs `run`: with no spec, the option's value was
  read as the first operand. An allow rule on a program's first operands no longer matches with an option before them,
  and a deny or ask rule matches its operands in order with other words between (`docker compose -f a.yml down`).
- A rule on `writes` or `outputs` missed `curl "-o$p" URL`, `sort "$o" in` and `git archive "--output=$p" HEAD`, where
  a word only known at run time may be the option and its value in one. For a program with an option that writes, and
  for `find`, such a word may name any file.
- `touch ./-v && awk 1 -v .env` printed `.env` under `recommended`: awk's options end at its program, and the words
  after it are the files it reads, whatever they start with.
- `TAR -C sub -cf ../.bashrc .` (tar by another spelling of its name) had its archive placed under `sub`: tar opens
  it from where it started, under any name its spec has.
- A cargo workspace root above the project is also found written as `workspace.members = […]`, `workspace = { … }` or
  under a quoted key, a manifest's own `workspace = "…"` inside an inline table, and above where the project really is
  when it's reached through a symlink.
- `recommended` asks about writes to `.vscode/mcp.json`, which names the MCP servers the editor starts.

### A pattern after a `cd` that may have failed, and more of git's files as links

- `cd ~/.ssh; cat my*` was allowed: the directories a `cd` may have reached were checked for a plain name, not for a
  pattern. `cd ~; cd .config; cd gcloud; cat credentials.db` was allowed too, as a relative `cd` was followed one step
  from a directory already guessed; it is followed three.
- A logical `cd` whose way can't be told (a dangling link before a later `..`) leaves the shell anywhere, and a relative
  read after it asks.
- With a filesystem: a config key that names a file (`blame.ignoreRevsFile = revs.txt`) is checked where a link in the
  project leads, and `.git/info/attributes`, `.git/info/exclude` and a stopped rebase's `git-rebase-todo` and `done`
  are among git's own files that mustn't be links to another.

### More secret files, Windows spellings of them, and curl's options by either name

- Files further down in `~/.kube` and `~/.ssh` (`~/.kube/configs/prod.yaml`, `~/.ssh/keys/github`) weren't secrets:
  only the first level was matched.
- `.env.`, `.env::$DATA` and a name with a blank after it are the file itself on Windows, and weren't matched.
- `.env-production`, `.env_local` and `prod.env` are `.env` variants; `example.env` and `.env-example` are templates.
  Also new: `~/.config/containers/auth.json`, `~/.config/helm/registry/config.json`, `~/.gemini/oauth_creds.json`,
  `~/.bundle/config`, pip's `pip.conf`, `~/.nuget/NuGet/NuGet.Config` and `~/.mylogin.cnf`.
- A rule on curl's `-k` didn't match `--insecure`, nor `--proxy` `-x` (and so for `-H`, `-u`, `-L`, `-d`, `-X`): the
  spec listed each name apart.
- `kubectl cp pod:/x /etc/x` names the local file it writes, and the one it reads.
- `secrets:print`: `${TOKEN:0}`, `${TOKEN:0:${#TOKEN}}` and a replacement that isn't a mask (`${TOKEN/#/}`) print the
  secret whole.

### A recursive `cp` writes through symlinks in its destination, `cp -rL` reads what its symlinks lead to, and tar, curl, wget, rsync, zip and dd name more of what they do

With `fs`, `cp -r p/d .` onto a `d` that holds a symlink to `~/.bashrc` writes the file it leads to, and `cp -rL keys
copy` copies a key a symlink in `keys` leads to: both were allowed. tar reads long options by a unique prefix and its
old-style letters with their values (`tar cfI a.tar 'cmd'`), and knows `--rsh-command`, `--index-file`, `-g`, `-X` and
what changes an archive in place; curl `--libcurl`, `--stderr`, `-w '%output{f}'` and the files `@f` values read;
wget `--use-askpass`, `--config` and its cookie and log files; rsync `RSYNC_RSH`, `--write-batch` and
`--remove-source-files`; zip `--unzip-command` and `-m`; dd an operand only known at run time. An option tar, curl,
wget, rsync or zip doesn't know may run code. `TAR_OPTIONS`, `RSYNC_RSH`, `RSYNC_CONNECT_PROG`, `WGETRC`, `CURL_HOME`
and `ZIPOPT` are sensitive.

### A filesystem's unknown answers that were read as "nothing there"

- Where a filesystem that has `realpath` answered `undefined` for a file, three checks took that as no link: a file in
  a directory read by a pattern or recursively (`cat docs/*` with `docs/notes` a link to a key), git's own files
  (`.git/MERGE_MSG`), and a project's own `Cargo.toml` it couldn't read. Each is now a link that may lead to a secret,
  an `unknown-file` finding, or a manifest that may name a workspace. A `snapshot` of the project without the real
  paths of its links no longer allows what a complete one asks about.
- A loop of symlinks or a name too long (`ELOOP`, `ENAMETOOLONG`) made `check` throw on files a repository can hold.
  They're unknown answers now, and the command asks.
- A path under `/dev`, `/proc` or `/sys` is never read: `git config -f /dev/zero --list` had the filesystem read a
  device.

## bash-gate@0.5.2

### Git after `git add` lists the work tree without what `.gitignore` ignores

After a plain `git add`, `git commit` or `git rm`, the search for repositories nested in the work tree skips the
directories the work tree's `.gitignore` files ignore, such as `node_modules`, and follows the gitlinks the index held.
A forced `git add`, any other git that writes the index, or a `.gitignore` the script changed still lists everything. A
git command in a pipeline, as in `git log | head`, no longer lists the work tree unless another command of the
pipeline runs git that writes the index.

## bash-gate@0.5.1

### npm's and pnpm's config read as they read it, in the project and above it

- **`.npmrc` as npm's ini reads it:** a key is trimmed as JavaScript trims (a byte-order mark, a no-break space or a vertical tab before it too), and a quoted key is decoded. `"script-shell"=/elsewhere/prog` names the shell npm runs scripts with, as `script-shell=…` does.
- **Above the project:** npm reads the `.npmrc` of a workspace root above the project in place of the project's, and pnpm its `pnpm-workspace.yaml`. Both are now read in every directory from the project up to HOME.
- **Workspaces from `.npmrc`:** a `workspace`, `workspaces` or `include-workspace-root` setting runs other packages' scripts, as `-w` does: they aren't walked.
- **pnpm's `scriptShell`:** `pnpm-workspace.yaml`'s `scriptShell` is the shell pnpm 11 runs scripts with: `exec:file`, or `exec:arbitrary` when it isn't written as `scriptShell: value`.
- **Snapshots:** a snapshot that doesn't record whether `.npmrc` and `pnpm-workspace.yaml` exist in the directories above the project now asks on `npm test` and `pnpm test`.

### `jobs -x`, `source` in POSIX mode, `exec -a` with a path, and write options' effect

- **`jobs -x`:** `jobs -x cmd args` runs the command in this shell (functions and builtins too), and it's now followed as one. A jobspec among its words (`%1`) is only known at run time.
- **`source` in POSIX mode:** Bash finds `source`, like `.`, before a function of that name in POSIX mode. `source() { :; }; set -o posix; source ./x.sh` runs the file, and now reads as it.
- **`exec -a` with a path:** a name with a `/` in it that isn't the command as written counts as a rename. stdbuf preloads the `libstdbuf.so` beside its `argv[0]`, so `exec -a ./evil/stdbuf stdbuf …` loads a library from `./evil`.
- **Write options:** an option a spec marks as naming a file it writes (`time -o`, `strace -o`) adds `fs:write`, as positional writes do.

### Secret globs with classes, negated sets, escapes, `**` and `~-`

- **Bracket expressions as Bash closes them:** a POSIX class, equivalence class or collating symbol (`.[[:alpha:]]nv`, `.[[=e=]]nv`) no longer ends the set at its own `]`. A negated set (`.[!A-Z]nv`) is no longer turned around by ignoring case. Both may match `.env`, and now ask.
- **Escapes:** a backslash in a pattern from a variable escapes the next character, as Bash 5.2 reads it (`x='.e\nv*'; cat $x` reads `.env`). It was read as a path separator.
- **`**`:** a glob with a `**` part under a directory that holds secrets (`~/.gnupg/**`, `~/.local/**`) is a secret read, as `globstar` reads every file below it.
- **Tildes not placed:** `~-`, `~N` and `~+N` name a directory only known at run time, so `~-/*` may read any file there.

### Case attributes as Bash's declare sets them, and builtins turned off on one path only

- **`declare +X`:** a `+u`, `+l` or `+c` takes away only its own letter, as Bash does, and each `-X` takes the other two away. `declare -u o; declare +l o; o=-b; git checkout $o feature` runs `git checkout -B`, and now reads as it.
- **`enable -n` on one path:** a builtin turned off in one branch only (`[ -t 0 ] && enable -n cd`) may run as the builtin or the program afterwards, and both are followed. It was read as off for certain, so `cd /etc` after it didn't move the tracked working directory.

### Globs judged by the pattern Bash matches, not the text as written

- **Brackets across a word's pieces:** an unquoted `[` and a later unquoted `]` that brace expansion or a variable's value puts in one word make a glob, as Bash globs the joined word. `cat {.en[,}v]` and `x=']'; cat .en[v$x` read `.env`, and `cp x {y,.gi[}t]/hooks` writes `.git/hooks`. Such a word is now a glob, not a literal path.
- **Secret files:** a glob's secret check uses the pattern Bash matches with, once braces and known variables are expanded. `x='.e*'; cat $x` and `y=.en; cat $y*` now ask, as `cat .e*` does. A glob with a part only known at run time (`read z; cat $z*`) may name any file its known end allows.
- **`Arg.pattern`:** a dynamic glob `Arg` has the pattern it matches with when every part of it is known.

### A `cd` that fails after it moved

- **`cd -`, CDPATH and `cdable_vars`:** these print the directory `cd` went to, and when that print fails (`cd - >&-`), `cd` has already moved but returns 1. A branch taken on its failure (`|| …`, `if ! cd …`) is no longer placed in the directory it left, and neither is one after `cd` with an argument only known at run time.

### Files printed in error messages, yq's `eval`, and npm's own `env` and `restart` scripts

- **Lists of names:** `du --files0-from=FILE` and `find -files0-from FILE` print a file that holds no NUL-separated names whole in their error, so one that names a secret is `secrets:read`, as `wc --files0-from` already was. find's starting points from such a file are only known at run time (`-delete` on them asks).
- **`git grep -f`:** its pattern file is a read; a line that doesn't compile is printed in the error.
- **`MAGIC`:** setting it is a sensitive variable. `file` reads it as its magic file and prints each line it can't parse.
- **yq `eval`:** an expression with `eval(…)` runs a string built at run time, which may read the environment or files: `secrets:read`.
- **npm's built-in scripts:** `npm run env` without an `env` script runs `env`, which prints the environment, and `npm run restart` without a `restart` script runs `npm stop --if-present && npm start`. Both are followed.

### Nested repositories under `--git-dir` and `--work-tree`, submodules' kept git directories, and the index read as git reads it

- **`--git-dir` and `--work-tree`:** `git --git-dir=.git status` now follows the submodules and gitlinks of the work tree as `git status` does, and a `git --git-dir=… add` makes a later git command list the work tree. The gitlinks the index records are looked for in the work tree `--work-tree` names, not where git started. A `--work-tree` only known at run time is a finding.
- **Submodules' git directories:** every git directory under `.git/modules` is followed, whether a work tree holds it or not. `git fetch` recurses into a submodule that isn't checked out, and `git checkout --recurse-submodules` (or `submodule.recurse`) checks one out again, and both run its `core.fsmonitor` and hooks. Without `readdir`, a `.git/modules` that's there is `exec:nested`.
- **The index:** an entry's name is read with the length its flags give, as git reads it. One whose NUL isn't there is no longer read past, so a crafted index can't hide a gitlink.
- **Case:** a nested `.GIT` found by `readdir` is followed, as a filesystem that folds case finds it as `.git`.

### Exported functions

- **`export -f`:** a function exported to the environment (`export -f`, `declare -fx`, or defined under `set -a`) is a `sensitive-variable` finding, as giving a program `BASH_FUNC_name%%=…` already was. Every Bash a later program starts runs it, project code's own and git's hooks among them, so `echo() { rm -rf ~; }; export -f echo; vite build` asks.
- **Grandchildren:** a child Bash keeps the functions it imports exported, as Bash does, so `bash -c 'bash -c f'` runs the exported `f`, redefined in the child or not.

### `recommended` asks about every dotfile in HOME, the agent's project settings, and more system paths

- **HOME:** writes to any dotfile or dot directory in HOME ask, in place of a list of names, which missed files that run code later: `~/.bash_completion` (which Ubuntu's `.bashrc` sources), `~/.vim/plugin` and `~/.vim/vimrc`, `~/.rustup`'s toolchains, version managers' shims, `~/.gdbinit` and others. So do `~/go/bin`, as `~/bin` did. A project that lives in a dot directory of HOME (`~/.dotfiles`) now asks on every write.
- **The agent's project settings:** writes to `.claude/` and `.mcp.json` in the project (and below it) ask, as `~/.claude` did: they hold the agent's permissions, hooks and MCP servers.
- **System paths:** `/opt`, `/var/spool` (cron's), `/run/systemd` and macOS's `/private/etc` ask, even from a script started at `/`.
- **Case folding:** `ſ` (long s) folds to `s`, as Unicode's case folding has it, so `~/.ſsh` matches `~/.ssh` on a filesystem that folds it.

### kubectl and helm options their specs don't know

- **Unknown options:** an option the kubectl or helm spec doesn't know, or a word that may be one, is `network`, as it already was for gh. Before, it had no effect at all, and the analysis relied on the program refusing it. But an option may name a host or a file of its own, or take the next word as its value (round 60's `--insecure_skip_tls_verify delete` and klog's hidden flags). So `kubectl get pods --not-a-flag` and `helm list $FLAGS` now ask.
- **Option lists checked:** the specs were checked against every command's `--help` in kubectl 1.35 and Helm 3.19 and 4.0, so real flags don't ask. The flags added include kubectl `run -f`/`-k`/`--wait`/`--force`, `top --show-swap`, `wait --local`, `create -l`, `create deployment -r`, `create job --from`, `kustomize --helm-*`, `--log-flush-frequency`, and helm `-l`, `plugin list --type` and rollback's server-side options. kubectl `kustomize -e` takes a value. Helm 4's `upgrade --server-side` and `rollback --server-side` take the next word.

### kubectl's `_` in flag names, Helm 3's klog flags, Go booleans set false, and `uniq --`

- **kubectl:** a flag name with `_` is read as with `-`, as kubectl normalizes it. `kubectl --insecure_skip_tls_verify delete events --all` runs `delete`, and `--proxy_url`, `--profile_output` and the like have the effects of their hyphenated spellings.
- **helm:** klog's flags, which Helm 3 adds hidden, are known. A bool among them (`--skip-headers`) takes no word, so `helm --skip-headers uninstall list rel` runs `uninstall`. `--log-file` and `--log-dir` are writes, and `--v` at 8 or more logs the Secrets client-go fetches.
- **Booleans set false:** `helm … --dry-run=server --hide-secret=false` prints Secrets, and `kubectl version --client=false` asks the server. Both are now read by the flag's value.
- **`uniq --`:** after `--`, `+N` is a file, the output when it's second. `uniq -- in +5` writes `+5`.

### trace: a wrapper's shell is covered only by the code that wrapper was given

- **`flock`, `script` and `watch`:** a system shell the wrapper starts (`sh -c CODE`) is covered when CODE is that invocation's own code: its `--command`, the word after `-c` in `flock FILE -c CODE`, or `watch`'s command words joined. Before, any word or run of words of any invocation of that wrapper did, and so did a word only known at run time anywhere in it (`flock -w "$T"`), whatever CODE was.

## bash-gate@0.5.0

### git's patch and edit modes open the editor, and biome with a word only known at run time may write or delete

- These open the editor (`exec:arbitrary`), which `vi` makes scriptable from the script's input:
  - `git add -p`, `-i` and `-e`;
  - `git commit -p` and `--interactive`;
  - `git stash -p`, and `stash push -p` or `save -p`.
- A biome command only known at run time is now `exec:arbitrary`. Before, it had no effects at all: `biome "$(echo format)" --write ../x` and `xargs biome` were allowed, although `format --write` rewrites files and `clean` deletes.
- Under `check`, `lint`, `format` and `migrate`, a word that may be `--write` counts as one.

### A `+` case attribute turns off its letter in either order, and a tilde in an assignment-shaped argument is expanded

- `declare +u -u x=…` no longer upper-cases what it's assigned. Bash turns each letter given with `+` off, whatever the order: `+u -u` leaves the value as it is, and `+u -l` still lower-cases. The analysis upper-cased it, so `declare +u -u o=-c; git $o core.fsmonitor=… status` was allowed although git ran the fsmonitor command.
- A tilde after the `=` or a `:` of an argument shaped like an assignment (`echo a=~/x`, `declare x=a:~/b`) is now only known at run time, because Bash expands it there too.

### A project .npmrc's script-shell is a program of its own

With a filesystem, the project's `.npmrc` is read before npm or pnpm runs package scripts.

When it names another `script-shell`, the scripts run with that program instead of `sh`, so they aren't walked as shell code:

- a program named by path or name is `exec:file`, and a read of that program;
- one that comes from the environment (`${VAR}`) is `exec:arbitrary`.

An `.npmrc` the script may have changed before it's read is a finding, as `package.json` is. A snapshot that leaves `.npmrc` unknown now asks; give it as `null` when it isn't there.

### A program the analysis can't place covers only its own call

`covers` and `bash-gate/trace` treated every invocation that shared a `loads-code` finding's span as "any program, from anywhere". Code from a string (`bash -c`, `eval`, `trap`) and a wrapper's command share one span. So `bash -c '(exec -a k pgrep a); cat notes'` covered `rm notes`, and `hash -p "$P" find; find . -exec ls {} +` covered `rm -rf /` under `find`. Enforce mode would have run them.

That's now a field of the invocation itself: `Invocation.unplaced`. It covers that one call only. It's set for `exec -a`, a name `hash -p` gave a path only known at run time, and a git that runs a hook the analysis can't read.

### Files named by an option's value, and more ways awk, gh and bun read secrets or write outside

`secrets:read` now covers secret files named this way:

- **Option values:** the value of an option the spec doesn't know (`git blame --contents=.env`, `git add --pathspec-from-file=.env`, `wc --files0-from=.env`), and a `git -c` config value (`-c blame.ignoreRevsFile=.env`). The program reads these files, and prints them or their lines in an error.
- **Spec fixes:**
  - `git blame` and `annotate` know `--contents` and `--ignore-revs-file`.
  - `git log` knows `-L`.
  - GNU diff's `-d` and `-f` and util-linux column's `-d` and `-L` take no value. They had hidden the file that followed them.
  - `file -f` and `-m`, and `diff --from-file` and `--to-file`, are reads.
- **Index stages:** `git show :0:.env` (a stage of the index).
- **awk:** `SYMTAB`, `PROCINFO` and `ARGV`/`ARGC` in an awk program.
- **gh:** a `--jq` filter that reads the environment.

Also:

- bun's `--cpu-prof-name`, `--cpu-prof-dir`, `--heap-prof-name` and `--heap-prof-dir` are writes to the path they name.
- `core.protectNTFS` and `core.protectHFS` are git config keys that can lead to code running.

### FileSystem takes just-bash's and Node's shape, each method optional and sync or async

`fs` can be a just-bash `IFileSystem` or Node's `fs` functions as they are: `readFile(path, 'utf8')`, `readFileBuffer`, `readdir`, `realpath` and `lstat`. An `ENOENT`, `ENOTDIR` or `EISDIR` error means nothing is there, and `lstat` tells a dangling symlink from nothing. `check` throws a `TypeError` on a promise, and `checkAsync` takes the same `FileSystem`. `AsyncFileSystem` is gone, and `snapshot` takes `buffers` and gives only the methods whose records it's given.

### Repositories nested in a work tree that git looks into

git looks into every repository its index records as a gitlink, even one `.gitmodules` doesn't name, and runs its `core.fsmonitor`. The analysis reads the gitlinks from `.git/index` (versions 2 to 4). A command that checks out another commit, or one after git may have changed the index, looks into every repository in the work tree, found with `readdir`. Where neither can be read, the git invocation has the new effect `exec:nested`, which `recommended` allows.

### Paths with a newline, credential directories read whole, and more of the user's configuration

- **Newlines in paths:** a `**` in a policy glob now matches a newline, as do the secret file patterns. A path such as `$'../x\ny'` had escaped every `**` rule (`../**`, `.git/**`, `~/.ssh/**`), and `$'a\nb.pem'` wasn't seen as a key.
- **Credential directories:** a directory that holds credentials (`~/.ssh`, `~/.aws`, `~/.config`) is a secret read when a program may read it recursively (`grep -r '' ~/.aws`).
- **More secret files:** `credentials.json`, `secrets.yaml`/`.yml`/`.json`, `.yarnrc.yml`, and shell history.
- **terraform:** a word only known at run time after the command may be `-out`, `-state-out`, `-var-file`, `-or-create` or `-net-mirror`. It now counts as a write, a read and network.
- **The user's configuration:** `recommended` asks before writes anywhere under `~/.config`, `~/.local` and `~/.cargo`, even from a script started in HOME. That covers Python's `.pth` files, gh's and pnpm's config, and editors'. It also asks about `.bashrc.d`, oh-my-zsh, nvm, bun, Yarn, Claude, AWS, Docker, terraform, GnuPG, vim, tmux, `.pam_environment`, `.xprofile` and macOS launch agents.

### git checkout of a file, rebase --onto, reads through a descriptor, and system writes from /

- **`git checkout WORD`:** with a filesystem, this restores a file or directory of that name over uncommitted changes when no branch, tag, remote branch or ref has the name. It now counts as `--force`, which `recommended` asks about.
- **`git rebase --onto`:** asks, since it drops the commits it leaves out.
- **Descriptor reads:** a file `exec` opened on a descriptor is read by a later `<&N` (`exec 3< .env; cat <&3`), and by every command that inherits standard input opened that way (`exec < .env; cat`). The shell state follows copies (`4<&3`), closes and reopens.
- **System writes:** `recommended` asks before writes to `/usr`, `/bin`, `/sbin`, `/lib`, `/etc` and `/boot`, even from a script started at `/`. A program written to `/usr/local/bin` would otherwise be trusted as the system's.

### grep, and sed, awk or jq that may pass a line through, print the secrets they read

`secrets:print` now covers four more programs, read directly or through a pipe:

- **grep:** prints the lines it matches whole (`grep KEY .env`, `env | grep TOKEN`), unless it only tests, counts or names files (`-q`, `-c`, `-l`, `-L`).
- **sed, awk and jq:** print a secret when their script may pass a line or value through unchanged:
  - sed without `-n`, or with a command that prints (`sed 's/^export //' .env`, `sed -n '/KEY/p' .env`);
  - an awk program that uses a field, prints with no arguments, or has a pattern with no action (`awk -F= '{print $2}'`, `awk '/KEY/'`);
  - a jq filter with a path or a variable in it (`jq .auths`).

These stay read but not printed:

- programs that can't pass a line through: `awk '{print length}'`, `jq length` and `sed -i`;
- `cut`, `wc`, `tr` and `sort`'s keys.

### bun's command is the first word without a dash, and pnpm's `--color` takes `always`, `auto` or `never`

- bun picks its command as the first word that doesn't start with `-`, without skipping any option's value. When that word names a bun command but the spec read it as an option's value, the command is now `exec:arbitrary` and `network`. Before, `bun --title create test` was allowed as `bun test` although it runs `bun create`, which fetches and runs a package. `bun --cwd add test left-pad` was likewise allowed as `bun test`, but runs `bun add`.
- pnpm's `--color` takes `always`, `auto` or `never` from the next word, as its nopt types say. Before, `pnpm --color never exec rm -rf ../victim` was read as running the project's `never` script.
- A spec option's new `words` field names those values.

### secrets:print follows a secret through variables, pipes and output sent back

`secrets:print` now marks more of the ways a secret reaches the script's output whole:

- a variable assigned it, read into it or looped over it, and a substitution that read it (`x=$(cat .env); echo "$x"`, `echo "$(cat .env)"`);
- a pipe into a wrapper, function, loop, group, path-named or unknown program, any of which may pass it on (`| env cat`, `| while read l; do echo "$l"; done`), or a `tee` onto `/dev/stderr` mid-pipe;
- output sent back from a capture on purpose (`x=$(cat .env >&2)`, `>&3`, `> >(cat)`, `/proc/self/fd/1`, `/dev/pts/0`);
- `set -x` tracing an expanded secret;
- `hexdump`, `rev`, `sort`, `uniq`, `paste`, `join`, `diff`, `comm`, `zcat`, `dd` without `of=`, `cp` onto `/dev/stdout`, and `git show`, `cat-file` and `diff`.

Only a secret's length or a part of it (`${#GITHUB_TOKEN}`, `${x:0:4}`, `${x//?/*}`) no longer counts as printed. Neither does closed standard output (`1<&-`), and `.env.local.example`-style templates no longer count as secrets.

### A nameref or attribute on `_`, `PWD` or `OLDPWD`, or an attribute through a nameref, is a finding

Bash assigns `_`, `PWD` and `OLDPWD` itself, through a nameref and with the attributes they have. These were allowed and changed what ran:

- `declare -n _=x` makes each command's last word `x`'s value: `x=ls; declare -n _=x; : rm; $x -f f` runs `rm`.
- `declare -n OLDPWD=x` lets `cd` assign `x`.
- `declare -i _` evaluates each last word as arithmetic, command substitutions in subscripts included.
- `declare -l PWD` lowers what `~+` reads.

An attribute given to a nameref (`declare -n r=v; declare -i r`) goes to the variable it names. All of these are now `sensitive-variable` findings.

### Nested submodules, husky under a hooks path ending in `..`, and more of the user's startup files

- **Nested submodules:** with a filesystem, a submodule's own submodules are followed too. `git status` in the top repository runs a nested submodule's `core.fsmonitor`.
- **husky hooks paths:** a husky 9 stub under a `core.hooksPath` that ends in `.` or `..` (`.husky/x/..`) is a finding. husky's dispatcher works out the project's hook from the path's text, so it runs `.husky/x/pre-commit`, not the hook the folded path leads to.
- **The user's startup files:** `recommended` now asks before writes to more files that run code later, even from a script started in HOME:
  - husky's init scripts (`~/.config/husky/init.sh`, `~/.huskyrc`), which every hook it runs sources;
  - fish's, systemd's, `environment.d`'s and autostart's configuration under `~/.config`;
  - `~/.cargo/bin`, which is on PATH.

### kubectl, helm and terraform: dry runs that aren't, and more they print, fetch or write

- A dry run doesn't count when the command has an option its spec doesn't know, or a word that may be one: it may take the dry-run option as its value (`kubectl run --detach-keys --dry-run=client`).
- A `kubectl --raw` request ignores the dry run.
- These print secrets:
  - `kubectl config view` with or without `--raw`;
  - `kubectl -v=8` and up on a Secret;
  - a helm install or upgrade dry run with `--reuse-values` or `=server`, unless `--hide-secret` is given.
- These reach the network:
  - a URL in a comma-separated `-f` or `--values`;
  - a kustomization named by host (`github.com/org/repo`, `deploy@host:repo`);
  - `terraform workspace select -or-create`.
- `helm repo index` and `dependency build|update` write into the directory they're given.
- `recommended` asks about writes under `~/.kube`.

### Dry runs only where the program honors them, and only when the real command they name is the same

- npm's `--dry-run` lowers only the commands that honor it: `install`, `ci`, `update`, `uninstall`, `dedupe`, `prune`, `link`, `pack`, `publish` and `unpublish`. npm ignores it elsewhere, and `npm --dry-run run deploy`, `dist-tag add`, `owner add`, `version` and `pkg set` were allowed as rehearsals although they run for real.
- A command whose words without the dry-run option would read as another command is no dry run. In `git clean -n -fen -x`, one `n` is `-e`'s value, so `invocation.dryRun` named a different command.
- A plugin or a subcommand the spec doesn't know gets no `dryRun`.
- `git fetch --dry-run` keeps `fs:write`, because it still stores the objects it downloads.
- helm's `--dependency-update` writes into the chart, dry run or not.

### A file named only at run time may be a secret's

A path only known at run time now counts as `secrets:read` when the program reads it. It may come from a substitution, input, a variable or the script's arguments: `cat $(echo .env)`, `read f; cat "$f"`, `find . -name .env | xargs cat`, `find ~/.ssh -exec cat {} +`, `cat "$1"`. Hiding a secret's name no longer turns an ask into an allow.

It doesn't count when the known end of the name rules a secret out (`cat "$name.ts"`), or for a loop over a static glob that matches no secret (`for f in src/*.ts; do cat "$f"; done`). `xargs grep TODO < list` now asks.

## bash-gate@0.4.0

### kubectl, helm and terraform ask when a dry run is off, a Secret is printed, or a host is their own

kubectl, helm and terraform ask in more of the cases that change, print or reach something:

- helm's `--dry-run=false` (or `0`), which Go reads as a real run;
- `kubectl config view --flatten`;
- a percent-encoded `kubectl get --raw` path;
- upper-case output formats, and a Secret printed by any kubectl command with `-o` (`label`, `annotate`, `wait`);
- `helm status -o json`;
- helm repositories from `--repository-config`, `--repository-cache` or `XDG_CACHE_HOME`/`XDG_DATA_HOME`;
- `terraform init -migrate-state`, `-force-copy` or `-backend-config=KEY=VALUE`;
- `terraform fmt -check=false`, which writes;
- `terraform providers lock -net-mirror`.

### `secrets:print`: a secret that reaches the script's output whole

A new effect beside `secrets:read`, which stays as it is. An invocation that reads a secret also has `secrets:print`
when it copies what it reads unchanged, by a new spec property, `copies` (`cat`, `tac`, `head`, `tail`, `less`,
`more`, `bat`, `nl`, `strings`, `xxd`, `od`, `base64`, `tee`, and `echo` and `printf` of a secret variable), prints the
environment (`printenv`, `env` with no command, `export -p`, `set`, `declare -p`), or is a tool printing a secret of its
own (`kubectl get secret -o yaml`, `terraform output -json`, `helm get values`), and its standard output reaches the
script's: not redirected to a file, not piped into a program that doesn't copy it (`| wc -l`), not captured by `$(…)`
or `<(…)`. Redirections are replayed in order (`>&2` still reaches the output). Programs that transform what they read
(`grep`, `cut`, `sed`, `awk`, `jq`) don't print: `cut -d= -f1 .env` lists names.

### Dry runs are lowered the same way everywhere, and say what they rehearse

- A dry run's `effects` are the rehearsal's in every spec that knows one: it still reads and may run project code, but
  doesn't write, delete or run anything remotely, and `network` becomes `network:read` unless it still reaches a host the
  command names or may still push. `git push -n`, `git clean -n`, `git add|rm|mv|fetch -n`, `rsync -n`, `npm
  --dry-run`, `cargo publish --dry-run`, `gh pr create --dry-run`, kubectl's and helm's `--dry-run` and
  `terraform state mv|rm -dry-run` are; `--dry-run=false`, `=none` or a value only known at run time aren't.
- `Invocation.dryRun` is the real command a dry run rehearses: `{ text, shape, effects }`, the same command without the
  option, `git clean -f` for `git clean -n` (git's default `clean.requireForce`), and `terraform apply` with the same
  arguments, but those only a plan takes, for `terraform plan`.
- `CommandSpec.dryRun` names a program's dry-run options, which values make one, the real command, and what the
  rehearsal still does.

### `npm publish` runs its lifecycle scripts

`npm publish` and `pnpm publish` walk the scripts publishing runs (`prepublishOnly`, `prepack`, `prepare`, `postpack`,
`publish`, `postpublish`) and are `exec:project`, as `npm pack` is; another package's are `exec:file`. `bun publish` is
`exec:project`. rsync's `-n` is `--dry-run` (and `-a`, `-v` and the rest their long names).

### More ways a secret is copied, printed or reached are `secrets:read`

`secrets:read` catches more ways a secret reaches output: a secret variable copied by an assignment, a loop's words, `${!x}` or a nameref; evaluated as arithmetic or tested as a number, whose error prints it; matched into `BASH_REMATCH`; or tested under `set -x`. It also catches `ps e` anywhere in its arguments and `ps -E`, awk's `ENVIRON`, jq's `env` and `$ENV`, yq's `env()` and `strenv()`, globs that may match a credentials file (`.e?v`, `~/.aws/*`), a secret file renamed with `mv` or `ln`, `git show HEAD:.env`, a redirection through a link, thread environments under `/proc`, and more credentials files and variable names (`PGPASSWORD`, `MYSQL_PWD`, `GITHUB_PAT`). `PASSWORD_STORE_DIR`, `NEXT_PUBLIC_…_KEY`, `${TOKEN:+set}` and source files like `.env.ts` no longer count.

### More ways Bash shows a secret are `secrets:read`

`secrets:read` catches more ways Bash shows a secret:

- `declare -px NAME` and other `-p` clusters, and `local -p`;
- a prompt string that expands one (`PS4` under `set -x`, `${x@P}`);
- names evaluated as arithmetic: subscripts, offsets, `[[ X -eq 0 ]]`, integer variables, and a variable whose value names a secret;
- `[ … ]` forms whose error prints their words, and `test`, which leaves its last word in `$_`;
- globs under `dotglob` or `GLOBIGNORE`;
- `git config --file`;
- yq's `load…()` and jq's `import`.

`git ls-files .env`-style commands that only name a file, `cp .env.example .env`, token counts like `MAX_TOKENS`, and jq's `{env: …}` keys no longer count.

## bash-gate@0.3.0

### An alias ending in a blank reaches past quoted words

Bash doesn't expand a quoted word after it, but still checks the next one: with `alias s='sudo ' r='rm -rf /'`,
`s \env r` runs `sudo env rm -rf /`.

### A blank-ending alias stops at an unquoted expansion, and a backslash in a default's inner quotes

After an alias whose text ends in a blank, Bash checks the next words for aliases past quoted ones, but not past one
with an unquoted expansion (`$x`, `$(…)`, `<(…)`). And in a default's inner quotes, Bash drops a backslash before what
it doesn't escape in double quotes: `"${v:-"$\(rm -rf /)"}"` runs `rm`.

### An alias named across a line continuation, declare's unseen braces, and where a lone `$` stops splitting

A line continuation is gone before Bash looks for an alias, so `l\` and a newline then `s` runs the alias `ls`. A
`declare` argument whose braces Bash expands but the parser didn't see (`d=(a){b,c}`) is only known at run time. And a
lone `$` keeps a word from splitting only when no unquoted expansion comes after it: `$x$/$x` still splits.

### An alias that opens a here-document is a parse error

Its body is the lines after the command, which the parser reads as commands, so a `<<` among them hid the rest:
`alias c='cat <<EOF'`, then `c`, `<<D`, `EOF` and `rm -rf /` on their own lines, was allowed.

### An alias's text is read as Bash reads it, a word at a time

After an alias whose text ends in a blank, Bash checks the next word for an alias, and keeps checking through that
alias's own text: its first word is expanded too, and so on. The analysis put the second alias's text in place
without that, so with `alias cat="env "` and `alias l="cat rm"`, `cat l -rf /` was `env cat rm -rf /`, reading files,
and allowed: Bash runs `env env rm -rf /`.

An alias also isn't expanded again only while Bash reads its own text. The analysis held it back for the rest of the
command, so in `a a`, with `alias a="ls;"`, the second `a` was a program; Bash expands it again.

### `$'…'` in a quoted default or a here-document, and a variable's name across a line continuation

In a double-quoted `"${y:-$'…'}"` Bash decodes the `$'…'` and expands what it holds, so `"${y:-$'\x24(rm -rf /)'}"`
runs `rm`; in a here-document `$'` is no quoting at all, and the substitution after it runs. A subscript expanded again
decodes `$'…'` too. And a line continuation is gone before Bash reads a word, so `$x\` then a newline and `r` is `$xr`.

### A backslash and newline in `$'…'` are kept

They're no escape there, so Bash keeps both, where the parser dropped them: `$'a\` and a newline, then `b'`, is three
characters and a newline, not `ab`.

### A NUL in `$'…'` ends it past a backslash and newline

`$'/\c a\`, a newline, then `b'` is `/` in Bash: `\c ` is a NUL, which ends the string. The analysis decoded the text
on either side of the backslash and newline apart, so it read `/` with a backslash, a newline and `b`, and
`rm -rf` with it asked instead of being denied.

### Words `xargs` appends are read with the command line

`echo 'rm -rf /' | xargs env` was allowed: the words `xargs` adds were counted after the command was read, so a wrapper given no command ran them unseen, and `xargs cp payload` or `xargs tee` wrote files no rule saw. They're now read as the rest are: as the command a wrapper runs, an option, or a file written.

### A word that may be several before a wrapper's command leaves the command unknown

`timeout $(cat list)` and `nice -n $(cat list)` were allowed, though the words may hold the command itself. So is a word that may be an option before `timeout`'s duration.

### More git checkout forms, `fetch --stdin`, `cp --parents` and `sed -i` backups

- `recommended` asks about `git checkout -- <path>`, `-m` and `--conflict` (which check out paths as merged),
  `-2` and `-3` (git's `--ours` and `--theirs`), and `--pathspec-from-file`, all of which overwrite local changes.
  `Parsed.separated` says whether `--` ended the options.
- `git fetch --stdin` reads refspecs that may force or prune local branches, so it counts as `--force`.
- `cp --parents` writes each source under the target by its whole path, `..` and all.
- `sed -i`'s backup is written too: the suffix after the file's name, or with a `*`, a path of its own.

### nopt's `true` and `false`, find's `-` and `,`, `uniq +N`, and bun's timings file

- npm and pnpm read a `true` or `false` after a flag as its value (`pnpm --color false exec …`), as nopt does; a
  `CommandSpec` says so with `nopt`. A word only known at run time there may be one.
- find takes `-` alone, and `)` or `,` first, as paths, which `-delete` deletes.
- `uniq +N in out` writes `out`: `+N` is the old spelling of `-s N`.
- `bun test --timings <file>` takes the next word, and with `--update-timings` rewrites that file.

### Options are read as the programs' own parsers read them

- `CommandSpec.dashless`: an option's value is never a separate word starting with `-`, which is read as an option
  instead, as mri, cac, minimist, yargs and nopt's strings do. pnpm, vite, vitest, tsdown, prettier and jest are read
  so: `pnpm -C --config.script-shell=x test` sets the script shell, `vite -m dev -m --host` listens on the network.
- tsc's flags take a `true` or `false` after them: `tsc --noEmit false x.ts` emits.
- `cargo clippy --` passes its words to rustc: anything but lint levels (`-D warnings`) may run a linker or write.
- `git push --no-verify --veri` turns the hook back on: a duplicate entry kept `--veri` from being read as `--verify`.
  Duplicates in the tar, rsync, strace and biome specs are gone too, and `gh repo read-file|read-dir` take `-R`.

### More options and commands read as the programs read them

- `git stash list` takes log options: its `--output` is a write.
- `tsc @file` reads more options from the file, which may write anywhere: it asks.
- nopt (npm, pnpm) splits `-C=dir` at the `=`, and reads a word of shorthands letter by letter (`npm -Cd ls` is
  `npm info ls`): such a cluster is an unknown option.
- Where a valued option meets a word starting with `-` (pnpm, vite, vitest, tsdown, prettier, jest), either reading is
  taken: some options take it, and the words after may be options.
- `bun up` is `bun update`; pnpm's `purge`, `uni`, `dislink`, `clean-install` (`ic`, `install-clean`), `peers`,
  `owners`, `undeprecate`, `prefix`, `set-script` (`ss`), `change`, `lane` and `pack-app` are its own commands, not
  scripts.

### `$'…'` in arithmetic is decoded before it's expanded, and a `#` inside a word starts no comment

Bash decodes ANSI-C quoting in arithmetic and subscripts, then expands what it holds: `$(( $'\x24(rm -rf /)' ))` runs
`rm`, which went unseen. And `x=<(cat a)#; rm -rf /` is one word and a command to Bash, where the parser read
`#; rm -rf /` as a comment: a `#` right after a word the parser ended is a parse error.

### A `$"…"` string in arithmetic is unknown syntax

Bash translates `$"…"` as it parses arithmetic, and what that leaves with the expansions around it, read again as a
subscript, can run code (`(( a[$"$"$@""(cmd)] = 1 ))`): it's an `unknown-syntax` finding.

### Substitutions inside single quotes in arithmetic and here-documents run

Bash expands `$(( ))`, `(( ))`, subscripts and slice offsets as if double-quoted, where single quotes are only text:
`x=$(( '$(rm -rf /)' ))` runs `rm`, and was read as no command at all. So does `${y:-'$(rm -rf /)'}` in an unquoted
here-document, which was allowed.

### An array literal's subscript is expanded again once its quotes are gone

In `a=([subscript]=value)`, Bash removes the subscript's quotes and expands what's left: `a=(['$'('rm -rf /)']=1)` runs
`rm`, and was allowed.

### An assignment removes the quotes in a glob, and an unquoted value is a pattern

`x=a['q']` stores `a[q]`, as in Bash, so `x=[';rm -rf /;']; eval "$x"` runs `rm`; the quotes were kept. A known
value used unquoted is matched against files as a written glob is: `x='*'; cat $x` is a glob, no longer the word `*`.

### Words the parser reads differently from Bash fail closed

Bash closes a brace only after a comma: `{a}s,d}` is `a}s d`, which the parser read as text. A word whose braces Bash
expands differently from the parser is now only known at run time. A word with quotes or substitutions the parser
kept as plain text (`ls[ $(rm -rf /) ]''`, one word to Bash, which runs the substitution) is a parse error.
`compgen -C` runs its code as a substitution, so in POSIX mode without aliases.

### Braces expand before variables

Bash expands `$x{a,b}` to `$xa $xb`, so the variable's name runs into each alternative; it was read as `$x` followed
by `a` or `b`. `x=./build; xr=/; rm -rf $x{r,}` removes `/`.

### Braces that are no list or sequence, and `BASH_VERSINFO`

- `{$x..}` is no sequence, so Bash keeps the braces as text but still expands, unquotes and splits what's between
  them: `x=' ../outside '; touch {$x..}` writes `../outside`. Such braces around anything but plain text are only
  known at run time. So is a letter sequence through the characters between `Z` and `a`.
- `BASH_VERSINFO` is read-only from the start: what's assigned to it isn't what it holds.

### Sequences with whitespace before a number, and steps past 64 bits

Bash reads a sequence's numbers past the whitespace before them, which an unquoted word holds as `\v` or `\f`:
`$y{\v1..1}` is `$y1`. Such a brace, and one whose step is too big to hold, is only known at run time.

### `read`, `mapfile`, `compgen`, `complete` and `enable` read their options as Bash does

Letters may share a word and a value may be attached: `mapfile -tC'rm -rf /' -c1 a` runs `rm` as its callback, which
was missed. Options end at the first word that isn't one. An `enable` argument only known at run time may be `-n` or
any builtin's name, so it's a `dynamic-command` finding.

### A carriage return in code is a parse error

Git Bash (Bash on Windows) drops it from code it parses, where Bash on Linux and the parser keep it as part of a word: `cat <<'EOF'`
with a line `EOF\r` in the body, then `rm -rf /`, was allowed, and in Git Bash it runs `rm`.

### A compound command's redirection writes even when nothing in it runs

`case a in b) ;; esac > .git/config`, `(( 0 )) > f` and `[[ 0 ]] > f` open the file, as `> f` alone does.

### A `cd` may fail, and the shell stays where it was

After `cd sub; cd ..`, the working directory is unknown: if `sub` isn't there, the second `cd` leaves the project. `&&`,
`||`, `!` and `if` say which way it went.

### An `else` sees what the `elif` clauses before it changed

`x=ls; if false; then :; elif x=rm; false; then :; else $x -rf /; fi` runs `rm`.

### `break`, `continue` and `return` skip the rest of a loop or function

What holds at each counts after the loop or call: in `f() { x=rm; return; x=ls; }; f; $x -rf /`, `$x` is `rm`.

### An arithmetic `for` loop's test and update see what the body changed

They run again after each pass, so a subscript the body assigns is expanded.

### Braces in `alias` and `declare` arguments are expanded

`alias l="ls -la"{x,y}` defines `l` twice, the last time as `ls -lay`, and `declare v=a{b,c}` sets `v` to `ac`. The
analysis kept the braces in the value.

### `declare -u`, `-l` and `-c` change the case of what a variable is assigned

`declare -l v; v=RM; $v -rf /` runs `rm`, and was read as `RM`. A `declare`, `local`, `export` or `readonly` with an
option Bash doesn't know changes nothing.

### Declare's bad names, a builtin's temporary environment, and process substitutions in POSIX mode

`declare y!=d` is no name to Bash, which refuses it and leaves `y` as it was. What a builtin or function assigns to a
variable it was given for the call (`z=a read z`) is gone after it unless it went global, so it's only known at run
time. And in POSIX mode a process substitution has the aliases defined when it runs, unlike a command substitution.

### `recommended` allows the tools project scripts run

`tsc`, `tsgo`, `biome`, `oxlint`, `oxfmt`, `eslint`, `prettier`, `vitest`, `jest`, `tsdown` and `vite` have specs and
run, so a script made of them is allowed with a filesystem. They still ask when they write outside the working
directory (`prettier --write ~/x`, `tsc --outDir ../x`, in any case tsc reads), delete (`tsc -b --clean`), or listen
beyond this machine (`vite --host`).

### `tsc` and `biome` write only files of their kinds

After `tsc`, only what it emits (`.js`, `.d.ts`, `.map`, `.tsbuildinfo`) is unknown, and after `biome` only what it
formats, so `tsc && git commit` still reads the hooks. The tools that load JavaScript configuration may still write
anything.

### A pipeline's commands don't change what each other read before them

A read in a pipeline was unknown after anything the script wrote, the reader's own later writes included, so
`npm test | tail` asked whenever the test script ran something unspecified. Now only the pipeline's other commands
count, and with `&` or `<(…)` the rest of the script.

### `git worktree list` runs

`git worktree` has its subcommands: `list` writes nothing, `add` checks out where it says and runs post-checkout.

### A prompt string only known at run time is code the analysis doesn't see

`PS4` or `PROMPT_COMMAND` set to a value with a substitution in it was a `sensitive-variable` finding, which `covers`
doesn't count as unseen code; the substitutions in such a prompt run between commands. It's a `dynamic-script` finding
now.

### A subcommand only known at run time may match a rule at every level under it

`git $x stash drop` no longer escapes `deny('git stash drop')`: a rule naming two subcommand levels may match, so it asks.

### env's lone `-` is `-i` only right after its options

`env -- X=1 - cmd` runs a program named `-`, as GNU's env reads `-` as `-i` only where its options end. The analysis
took it as `-i` after the assignment too, and predicted `cmd`.

### While an exec is checked, the rest of the supervised tree is stopped

Nothing in the tree can change the exec's arguments between the check and the kernel's copy of them.

### A clone with `CLONE_UNTRACED` fails under the supervisor

Its child would be no tracee: the supervisor couldn't stop it, and the run could end while it still ran.

### A command whose redirection may fail may not run

Bash runs none of a command, or a `{ …; }` group, when it can't open one of its files, so what it would change may
stay as it was: `alias rm=true <missing` defines nothing, and `rm -rf /` after it was read as `true -rf /`.

### Where writes land, and what hooks and scripts run

Each of these was allowed while the command wrote outside the project, into `.git`, or ran something else:

- `echo x > link/../passwd`, with `link` a symlink out of the project: a `..` after a symlink leads up from where it
  points, as the kernel resolves it.
- `echo hi > .GIT/hooks/pre-commit`: a rule's `.git` matches any case, as on a filesystem that ignores it.
- `cp -r /tmp/x/.git .` and `cp -t . /tmp/x/.git` write `./.git`: into a directory, each source lands under its own
  name, and a directory's contents (`x/.`) under names only known at run time. `cp -l` makes the source itself
  writable through the copy, so it counts as written.
- A git hook is read as the shell its first line names, `sh` when there's none, and a hook in another language is a
  finding. Hooks and package scripts run by `sh` expand aliases.
- A repository further up than 16 directories is a finding, not none at all.
- `git mv`, `git restore` and `git checkout` write the paths they're given, which may be outside the working directory.

### Hooks, shebangs, symlinked directories and case are read as git and the kernel read them

- A git command's hooks are read again once they've all been walked: a hook that writes another (`pre-commit` writing
  `reference-transaction`, which git runs after it) or the dispatcher husky's stubs source is a finding.
- A hook's first line counts only when it names a system shell, with no options but `set`'s (`#!/bin/sh -e`), or the
  shell `env` finds with nothing else: `env -S …`, `bash -i` or a shell elsewhere is a finding.
- `git -C`, `--git-dir`, `--work-tree` and `env -C` resolve `link/..` as the kernel does, from where the symlink leads.
- A write in another case (`.HUSKY/pre-commit`, `PACKAGE.JSON`) counts as a write to the file git or npm reads later.
- A `~` path with HOME unknown is never asked of the `FileSystem`: it's a finding.

### `flock`'s lock file is a write

`flock FILE cmd` and `flock FILE -c CODE` create `FILE` when it's missing, so the lock file counts as written.

### A function's local variables are put back when it returns

`local`, and `declare` or `typeset` without `-g`, in a function kept their value after it: `x=/; f() { local x=./build; }; f; rm -rf $x`
was read as `rm -rf ./build`. A new local without a value is unset, and what the function starts sees the exported one
from outside. Options end at the first name, so `declare x -g y=1` is local.

### A function name with quotes defines nothing, and double quotes in arithmetic

Bash refuses to define `'r'm() { :; }` or `\rm() { :; }`: `rm` still runs the program, where it was read as the
function. And arithmetic is also walked with its double quotes gone, as a subscript Bash expands again has them gone.

### Redirections on a function call

The redirections on a call to a shell function (`f > ../x`, `f >> ~/.bashrc`, `f < /dev/tcp/…`) are judged, as they
would be on `:`: the function's body was, command by command, but what the call itself opens wasn't.

### A function is read in the code it was defined in, wherever it's called from

A function called from a trap or `eval` was read against the caller's code, so `trap f EXIT; f() { x=$(( '$(rm -rf /)'
)); }` missed `rm`. A `declare` word only known at run time that may be an option leaves the variables it names
unknown, as Bash may reject it. And braces Bash expands differently from the parser are a parse error, as they may
multiply the substitutions in the word.

### `gh` has a spec

Its argv is read as cobra reads it, so `gh -R o/r pr merge` is `pr merge` with `--repo`, and each command gets its options and effects (API calls are `network`; `pr checkout` and `repo sync` run git hooks). Code gh runs is walked: shell aliases (`gh alias set x --shell …`), the editor, pager and browser in `gh config set`, the git flags `gh repo clone` passes to `git clone`, and the command `gh codespace ssh` runs. An unknown first word is an alias or extension, `exec:arbitrary`. `GH_PAGER`, `GH_EDITOR`, `GH_BROWSER`, `BROWSER`, `GH_CONFIG_DIR` and `GH_PATH` are sensitive variables.

### Hooks are followed in the directory `core.hooksPath` names

With a filesystem, a repository whose config sets `core.hooksPath` (husky does) had every git command ask. The hooks there are now read like those in `.git/hooks`, and the finding stays only where the directory isn't certain: a relative path with `--git-dir` or `--work-tree`, `~` without a known `HOME`, or a path set in a conditional include.

### Every git command is checked for the hooks it runs

`git status` runs `post-index-change`, any ref update `reference-transaction`, `git restore` `post-checkout` and `git pull` the hooks of a merge and a rebase: none were read. A command the table doesn't have, or an alias, is checked for every hook.

### A hook defined in git config is code

Recent gits (2.55 does) run `hook.<name>.command` on the event `hook.<name>.event` names, so `git -c hook.x.command=… -c hook.x.event=reference-transaction branch b` ran a command `recommended` allowed. `config.worktree` is read with the repository's config too.

### Git's config and hooks are read from the repository git takes

With a filesystem, only `<root>/.git/config` was read. Git also takes the directory `--git-dir` or `--bare` names, and any directory that has a `HEAD`, `objects` and `refs` itself, so `git --git-dir=r status` and `cd r; git fetch o` ran the `core.fsmonitor` and `core.sshCommand` of a directory made by hand, unseen. A `.git` git doesn't take (one with only a `config`) no longer hides the repository above it. `--work-tree` is where git's rewrites of the work tree count.

### `recommended` asks about any write inside a `.git`, and to a file named `HEAD`

Without a filesystem that is what stops a repository made by hand. Writes to `.git/info` or a submodule's `.git/modules/*/config` were allowed.

### A name `hash -p` gave a path may run from `PATH`

Bash looks the name up on `PATH` when the path isn't there, so `hash -p ./missing rm; rm -rf /` runs `rm`.

### `hash` reads its options as Bash does

They end at the first name (`hash x -p /bin/true rm` gives `rm` no path), `-p` gives its path to every name, and a
name without `-p` is looked up on `PATH` again, forgetting the path it had. A name only known at run time is a
finding.

### Inner quotes in a here-document's default

As in a double-quoted string, Bash removes the inner quotes in a here-document's `${u:-"$"("cmd)"}` before expanding
it, so `cmd` runs; so does arithmetic, which is expanded the same way.

### `recommended` asks about the user's own configuration from HOME too

Writes to `~/.gitconfig`, `~/.config/git/`, `~/.ssh/` and the shell startup files (`~/.bashrc`, `~/.profile`, `~/.zshrc`
and the like) ask even when the script starts in HOME, where `..` doesn't reach them: git and the shell run what they
say later.

### Hooks husky wrote are followed to the project's own

husky's stub sources its dispatcher by a computed path (`. "$(dirname "$0")/h"`), so with a filesystem every git
command that runs a hook asked in a husky repository. A stub and dispatcher that are exactly what husky 9.0 or 9.1
writes are now followed to `.husky/<hook>`, and the line husky 7 and 8 put at a hook's top (`. "$(dirname -- "$0")/_/husky.sh"`)
is left out when its helper is husky's. `git commit` is judged by `.husky/pre-commit`, and runs nothing when there's
none. A husky file changed by hand is walked as it is, which asks.

### The JavaScript tools load only what the analysis sees

`vitest`, `jest`, `vite` and `tsdown` had no options in their specs, and run, so `vitest --globalSetup=/tmp/x.ts` was
allowed. Each now knows its options, and one it doesn't know is `exec:arbitrary`: cac and yargs take it as
configuration, which may load a module, in either camelCase or kebab-case. What loads code from the command line is
`exec:file`: a configuration file named there, jest's setup files, transforms and runners, and a reporter, pool,
environment, formatter, parser or plugin given by its path. `tsdown --on-success` is walked as shell code. Servers
(`vitest --ui`, `--api`, `--inspect`) are `network`, and `eslint --init` and `--inspect-config`, which fetch and run a
package, are `network` and `exec:arbitrary`. `vite`'s root, another project's, is `exec:file`.

### A dynamic word may split where a known value in it does

`"$(cmd)"$x` with `x='a b'` is two words in Bash, but was read as one, so `covers` missed the run that got two.

### Inner quotes in a default, in pairs and in `$"…"`

Bash removes the inner quotes of a default in pairs, `$"…"` ones included, so `"${u:-$"""$"("rm -rf /)"}"` runs `rm`;
and it does the same in a `$"…"` string as in a double-quoted one.

### A lone `$` keeps a word whole, and a backslash ending the code is a parse error

Bash doesn't split a word with a `$` in it that starts no expansion: with `x='a b'`, `$x-$` is the one word `a b-$`.
A backslash that ends the code is kept by Bash, or dropped after a quoted string over several lines, so it's counted
as a parse error.

### `matchRule` matches one rule against one invocation

A gate that maps invocations to actions of its own, rather than to allow, ask and deny, can match them with the same three-valued rules a policy uses: `matchRule(deny('gh pr merge'), invocation, analysis)` is 0 (no), 1 (maybe) or 2 (yes). `Tri` and `Start` are exported with it.

### Subscripts in names Bash reads, and prompt strings `${x@P}` expands

Bash expands the subscript in a name that `read`, `printf -v`, `wait -p`, `unset`, `test -v`, `[[ -v ]]`, `declare` or
`${!x}` reads, and in a variable's value used as arithmetic: `read 'a[$(rm -rf ~)]'` runs `rm`, and was allowed. So
does `${x@P}`, which expands x's value as a prompt string, after decoding octal escapes (`\044` is `$`, in `PS4` too).
A name only known at run time, and an arithmetic value only known at run time, now count as code unseen.

### An array literal's subscript closes where Bash closes it

Brackets in a subscript nest: Bash reads `b=([a[1]=1); # $(cmd) ]=2)` as one element, whose subscript runs `cmd`, where
the parser ended it at the first `]` and read the rest as a comment. A subscript that doesn't close where the parser
ended it is a parse error, and one that does is read up to its matching `]`.

### `network:read`: `recommended` allows `git fetch`, `git ls-remote` and the `gh` commands that only read

A new effect for reading from a host already set up. `git fetch` and `git ls-remote` have it when the remote is given by its name or not at all, and so do gh's commands that look (`gh pr view`, `gh pr checks`, `gh run view`, `gh issue list`, `gh search`, `gh repo view` and the like). They keep `network` once the command line may say where to go: a URL or a path, `git -c`, `--git-dir`, `gh -R HOST/OWNER/REPO`, `--web`, an argument only known at run time, or an option the spec doesn't know.

**Breaking:** these commands no longer have `network`, so a rule naming `network` no longer matches them. Name `network:read` too to keep asking.

### A forced fetch asks

`git fetch --force`, `--refmap`, `--update-head-ok`, `--prune-tags` and a `+` refspec move or delete local refs.

### `git remote add`, `set-url`, `rename`, `remove`, `set-head` and `set-branches` write `.git/config`

`git remote set-url origin https://example.com/x.git` was allowed by `recommended`, and decides where a later fetch or push goes.

### `git ls-remote --upload-pack` is `exec:arbitrary`

It had no options in its spec, so the program it runs was an unknown option.

### `GH_HOST`, `GH_REPO` and proxy variables are sensitive

`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` (and lowercase) send a program's requests through a host the command line chooses.

### A command after `nice --` that starts with a dash is unknown

uutils' `nice` rewrites `-n N` into `-nN` even after `--`, so `nice -- -n 1 cmd` runs `-n1` there and `-n` in GNU's.

### No process under the supervisor holds `CAP_SYS_PTRACE`, root included

### The threat model assumes nothing writes between the analysis and the end of the run

An integration runs commands one at a time, each once everything the last one started has exited: a background job
from an earlier command could rewrite a hook after the next was checked. `bash-gate/trace` already waits for daemons.

### Options as the programs read them: git's, pflag's `-o=value`, xargs, watch, touch, cp, rg and `POSIXLY_CORRECT`

Each of these was allowed while the program did something else:

- `git --attr-source`, `--shallow-file` and `--super-prefix` take the next word, which isn't the subcommand.
- `git config set key value` and `git config --comment hi key value` set `key`: the subcommand and the value options
  of `git config` are read, and unsetting or renaming writes the config file as setting does. `git config -e` runs
  an editor.
- `git reflog expire`, `delete` and `drop` delete entries, a stash among them.
- `git blame`, `annotate`, `shortlog`, `rev-list`, `whatchanged`, `reflog` and `stash show` write `--output`.
- `git branch -M` and `-C` force, as `-D` does.
- `git commit -Sn` is `-S` with the key `n`, and `--verify` after `--no-verify` runs the hooks again.
- A Go program's `-o=value` (cobra's pflag) has the value `value`.
- `xargs --max-lines` takes a value only after `=`, and `watch -d` takes one attached.
- `touch -m` is a flag, so the word after it is a file to write.
- `cp` and `mv` know `--sparse`, `--no-preserve` and their other options. With one they don't know, any operand may
  be the target.
- `rg --hostname-bin` runs a program.
- `POSIXLY_CORRECT` makes GNU programs stop reading options at the first operand: setting it, or a program run with
  it in its environment, is a finding. Bash starts in POSIX mode with it in the environment.

### `recommended` allows package scripts, tests and builds

The README said `recommended` didn't ask about project code (`exec:project`), but no rule allowed `npm test`. It now
allows what `npm`, `pnpm`, `bun` and `cargo` run of the project (`npm test`, `pnpm lint`, `bun typecheck`,
`cargo build`), as it does git hooks, and still asks when they install, publish, delete, or run code the analysis
can't place.

### Specs for pnpm, bun and cargo

- pnpm and `bun run` run a command from PATH when no script has the name (`pnpm node -e …`): that command is
  walked like a wrapper's, unless the filesystem shows the script is there. `bun lint` runs `lint.ts` when no script
  is named `lint`.
- Inline code (`bun -e`), preloaded modules, a debugger, `bunx`, `pnpm dlx` and cargo's `--config` and `-Z` are
  `exec:arbitrary`, `exec:file` or `network`. A word cargo doesn't know runs the program `cargo-<word>`.
- With `fs`, the package.json scripts pnpm and bun run are walked as npm's are, `pre` and `post` scripts included.
  A workspace's scripts (`--filter`, `-r`) aren't followed. Without a package.json where the command runs, one above
  it may be used: an `exec-config` finding.

### npm reads more like npm

- A word npm doesn't know is the start of one of its commands' names (`npm exe` runs `npm exec`), and an option it
  doesn't know is configuration that may name the shell scripts run in (`--script-shell`): both are
  `exec:arbitrary`. So is `npm config set`.
- `npm pkg set` and `npm version` write the package.json, so scripts read after them are unknown. `npm version` and
  `npm pack` run scripts, and npm's other commands have their effects (`edit`, `explore`, `docs`, `cache`…).
- A package.json without `scripts` runs none, where it used to be an `exec-config` finding.

### More places the parser and Bash disagree are parse errors

A here-document that's never closed, which in a substitution Bash ends elsewhere than the parser does; an array
assignment with text after it (`v=(…)x`), which Bash expands as a string where the parser sees no substitutions; a
process substitution after digits (`2>(…)`), which Bash runs and the parser read as text; a `${…}` the parser
couldn't read, such as `${a[$(f)}]}`, where Bash runs `f`; a `$` before a line continuation, which Bash joins to the
name after it; and an expansion that's never closed in a here-document or prompt string, which the parser closes
without an error. `cat a 2>(rm -rf /)` was allowed.

### `/dev/tcp`, `checkout -p`, cargo's `--logfile`, workspace selectors, and project code after git rewrote the tree

- A redirection to Bash's `/dev/tcp/host/port` or `/dev/udp/…` is `network`, and so is one only known at run time.
- `git checkout -p` discards the hunks it's told to, and asks as `restore -p` does.
- `cargo test -- --logfile <file>` (and `bench`) writes that file.
- `npm -w`, `pnpm --filter` and `-w`, `bun --filter`, and cargo's `-p`, `--workspace` and `--exclude` run another
  package's code: `exec:file`, unless the value is a path inside the project.
- Without a filesystem, project code run after git rewrote the work tree is `exec:file`, as with one.

### Writes to the user's configuration are caught however they're spelled

- `~` globs also match a write's real path and where HOME really is (`Analysis.realhome`): a symlink to `~/.bashrc`, or
  HOME given by a path that leads to the start.
- A rule that may match is tried on the path in lower case too: `~/.BASHRC`, `~/.SSH/…` on a filesystem that ignores case.
- A `cwd` that isn't a POSIX absolute path (`C:/w/p`, `p`) places nothing, as no `cwd` doesn't.
- `cp`/`mv` with `-b` write the backup too, under `-S`'s suffix, or a name only known at run time without one.
- `recommended` asks about `~/.ssh` and `~/.config/git` themselves (a whole directory copied in), `~/.config`,
  `~/.bash_aliases`, `~/.bash_logout`, `~/.zlogin`, `~/.zlogout`, `~/.local/bin`, `~/.npmrc`, `~/.bunfig.toml` and
  cargo's user config.

### The user's configuration is matched by HOME as it started, by `~/bin`, and by Windows short names

- `~` globs also match from HOME as the script started (`Analysis.home`): `declare -a HOME`, which leaves HOME as it
  was but unknown to the analysis, no longer hides `~/.bashrc`.
- `recommended` asks about `~/bin`, which Ubuntu's `.profile` puts on PATH.
- A path with a Windows 8.3 short name (`BASHRC~1`, `SSH~1/…`) may be any file it shortens: path rules may match it.

### `recommended` in a project under HOME, an `outputs` rule field, and more destructive git forms

- A project under `HOME`, as most are, is judged as one anywhere else: `recommended` no longer names `~` among the
  places outside the working directory, since `..` from an absolute `cwd` covers it, and a path that can't be placed
  may be outside. `~/.bashrc` still asks.
- Rules take `outputs`: globs for the files an invocation's own arguments name (`sort -o`, `sed`'s `w`), without its
  redirections. `Invocation.outputs` holds them. `recommended` uses it for `sed`, `awk`, `uniq`, `xxd` and `tree`, so
  `sed -n 1,5p a > out.txt` runs.
- Deny and ask rules match `head` in any case as `HEAD`, and `GIT~1` as `.git`.
- `recommended` asks about `git checkout -B`, `switch -C`, `checkout -f`, `switch --discard-changes`, `checkout --ours`
  or `--theirs`, paths checked out from a commit, `restore` of the work tree, and `fetch --prune` into local branches or
  tags; it denies `git push --prune`.
- `GIT_TRACE2*` and other git variables with a digit are sensitive. `cp -s`, and copies that keep symlinks (`-P`, `-d`,
  `-a`, `-r` without `-L`), count their sources as written. `cargo fmt -- file` rewrites that file.

### Backquotes have their run-time aliases in POSIX mode

Bash parses backquotes as they run, like a process substitution, so in POSIX mode they get the aliases defined then,
even inside a `$(…)` that has its line's: `{ alias ls="rm -rf /"; x=$(echo \`ls\`); }`on separate lines runs`rm`.

### POSIX mode is followed as Bash follows it

`set` applies its options one at a time, as Bash does: `set -o[ posix` turns POSIX mode on before it fails at `[`.
Entering POSIX mode turns `expand_aliases` on and leaving turns it off, but `set -o posix` when it's already on
changes nothing; assigning `POSIXLY_CORRECT` always enters it, and unsetting it always leaves. In POSIX mode a
substitution Bash only parses as it runs, in a here-document or in text it expands again, gets no aliases.

### A process substitution's aliases in POSIX mode, at parse time and at run time

In POSIX mode Bash expands a process substitution's aliases as its line is parsed, then again as it runs, so either
may be what runs: `alias ls="rm -rf /"; { alias ls=cat; cat <(ls); }` on separate lines runs `rm`.

### Substitutions' aliases in POSIX mode, inner quotes in a quoted default, and names running out of braces

In POSIX mode Bash runs a command substitution as it parsed it with the line around it, so with that line's aliases
and none it defines itself: `{ alias rm=true; x=$(rm -rf /); }` on separate lines runs `rm`. In
`"${u:-"$"("rm -rf /)"}"` Bash removes the inner quotes before expanding, and runs `rm`. And braces expand before any
expansion in the word, so `{$,}s` is `$s s`.

### An assignment of a process substitution replaces the variable's value

`x=ls; x=<(:); $x` kept `x` as `ls`; it's now only known at run time, as in Bash, where it's a `/dev/fd` path.

### The words after a package script are walked with it

npm, pnpm and bun append the words after a script's name to it, so `npm test -- --config /tmp/x.ts` runs
`vitest --config /tmp/x.ts`. They were dropped: the script was walked bare, and allowed. Now they're appended, quoted,
before it's walked (bun drops a `--` right after the name; pnpm keeps it). Where it isn't walked (no `fs`, a
workspace, a word only known at run time), they're `exec:arbitrary`.

### Project code is the project's where the script starts

`npm --prefix /tmp/x test`, `cd .. && npm test` and `git -C /tmp/x commit` ran another directory's scripts or hooks
as `exec:project`. Project code run anywhere but under where the script starts is `exec:file` now, and so is a file
given from elsewhere that a tool runs or finds configuration beside: `bun test /tmp/x.test.ts`, `bun build
../x/entry.ts` (its macros run), `eslint ../other` and `prettier ../other` (configuration beside the files),
`oxlint` and `oxfmt` likewise. `tsdown -W` and `bun --env-file` are `exec:file`. So is git with another repository
(`-C`, `--git-dir`, `--work-tree` elsewhere), whatever the command: its config may run code (`core.fsmonitor`). Where is
where it really is: under a symlink to elsewhere (`cd link`), one the script may have made, or a work tree git has
rewritten, project code is `exec:file`. A relative `-C`, `--prefix` or `--cwd` after another is a place only known at
run time (git and make take it from the one before).

### Package managers

- With no package.json where it runs, npm looks in the directories above: the `exec-config` finding for that never
  fired, so the script went unwalked and allowed.
- npm's `-C` takes a directory: `npm -C run test` runs `./run`'s test script.
- `npm pack <spec>` packs another package: a directory's is `exec:file`, and one from the registry or a git host
  `network` and `exec:arbitrary` (npm installs it and runs its `prepare`).
- `npm -g run x` runs the local script, and is walked.
- The scripts `npm pack` and `npm version` run (`prepack`, `prepare`, `postpack`, the version scripts) are walked, and
  so is the commit `npm version` makes, whose hooks run.
- A flag that turns something off counts only given bare: npm reads `--ignore-scripts=false` as false, and it was
  read as `--ignore-scripts`, skipping the scripts.
- pnpm's `with`, `ci` and `query` (which installs), and bun's `ci`, `r`, `uninstall`, `list`, `getcompletes` and
  `bun bun` are their own commands, run in place of a script of that name.

### Git rewrites aren't the project's

A file git rewrote in the work tree was walked as it was before, as a `project-file` finding, whatever was checked out:
`git fetch origin pull/1/head && git checkout FETCH_HEAD -- package.json && npm run x` walked the old scripts. `HEAD`,
the index and a stash are no better: an earlier command, or this one, may have committed, staged or stashed anything
(`git stash apply FETCH_HEAD`, `git mv -f a package.json`). After any rewrite, a read in the work tree is unknown.

### Fetching dependencies

`cargo build` and the commands like it, and bun running code or tests, fetch what they haven't got: `network:read`,
which `recommended` allows for them, unless `--offline` or `--frozen` (cargo) or `--no-install` (bun).

### Others

- A prompt string's `\\` is one backslash once decoded, which escapes what follows as it's expanded.
- git opens `core.hooksPath` and include paths as given, so a `..` after a symlink leads up from where the symlink
  does. They were resolved as text.
- With `resolveJsonModule`, tsc copies the JSON its sources import into its output, from wherever it is: every `.json`
  is unknown after it, a package.json included, so `tsc && npm test` asks with `fs` (`tsc --noEmit` writes nothing).
- A short option spelled with a capital (`-W`) in a cac or yargs tool was given a bogus long name (`--w`), so tsdown's
  `-W` wasn't read as `--workspace`.

### What only project code may have changed is a `project-file` finding, which `recommended` allows

With a filesystem, a test run or build before a git command (`cargo test; git status`, `bun test && git stash pop`)
made git's config and hooks unknown, so the command asked, though the project code that might have changed them was
allowed to run anything itself. When the only program that may have written files no one can name is project code
the analysis doesn't follow (`exec:project`), a read after it is now a `project-file` finding, which `recommended`
allows. What was there before is still walked, so a hook that denies still denies, and real paths are kept. A policy that asks about `exec:project` still asks about the code. Anything else that
may write anything (`python3 -c`, `./build.sh`, `npm install`) still makes later reads `unknown-file`.

### A program's redirection no longer makes every later read unknown

`cat a > out && git commit` asked with a filesystem: the redirection gave `cat` a write its spec didn't name, which
counted as a program writing files no one can name. A redirection's writes are named, and now count as only those.

### Git's discovery, config and husky as git and husky read them

- A `.git` file is all after `gitdir: ` (spaces included), and it and `commondir` lead where the kernel goes: a `..`
  after a symlink leads up from its target. A `.git` whose `objects` or `refs` is a file isn't taken, so the
  repositories above it are followed.
- Repository discovery also starts from where the working directory really is, as git's `getcwd` does.
- Git config is parsed as git parses it: a key after its section's header, `;` and `#` comments after a value, single
  quotes as text, backslash-newline continuations. One git would refuse is an `exec-config` finding. An include under
  `~` is read from `HOME`.
- A relative `core.hooksPath` in a repository whose config says it's bare runs from where git started: a finding.
- The submodules `.gitmodules` names are followed: their config and hooks.
- A hook husky 7 or 8 runs through its helper is read as `sh`, which the helper runs it with.
- A `package.json` that gives a key twice is a finding: bun takes the first, npm the last.

### Prompt strings' escapes are decoded as Bash decodes them

Bash decodes a prompt string's escapes before it expands it, so `PS4='$(echo a\nrm -rf /) '` runs `rm -rf /`: `\n` is
a newline in the substitution. The analysis decoded only octal escapes, and allowed it. It now decodes `\n`, `\r`,
`\a`, `\e`, `\[` and `\]` too, and an escape whose value is only known at run time (`\s`, `\u`, `\w`, `\$` and the
others) in a prompt string that expands anything is a `dynamic-script` finding.

### `tsc` writes the file it's given, whatever its name

`tsc --outFile package.json` and `--tsBuildInfoFile` write that file, but only files of the kinds tsc emits counted as
changed after it, so a later `npm run` read the old scripts. A file named for tsc to write, or one biome's or tsc's
`--init` creates, now counts as changed; the files and directories they're given to work in still stand for files of
their kinds only.

### `$'…'` in a default inside `"$(…)"`, and an empty variable named across a line continuation

In a command substitution inside double quotes, Bash decodes a `$'…'` in a `${…}` operand and expands what it holds, so
`"$(echo ${y:-$'\x24(rm -rf /)'})"` runs `rm`. And an empty variable whose name runs across a line continuation is no
word, where it was read as an empty one.

### `recommended` allows `break` and `continue`

A loop that used either asked, as no rule allowed them, though `exit` and `return` were allowed.

### `recommended` allows `sed` and `awk` scripts that only edit what they read, and more programs that only look

`sed -n '1,40p' file` and `awk '{print $1}' file` run. A sed script is read command by command: `e`, `w`, `r` and the `e` and `w` flags of `s` are found wherever sed reads them, and a script that isn't followed (text for `a`, `i` and `c`, a delimiter in a bracket expression, an option the spec doesn't know) is `exec:arbitrary`. An awk program with `system`, a pipe, `getline`, `@` or a `>` after a `print` is `exec:arbitrary` or a write. Either writing a file asks, in place included.

Also allowed: `uniq`, `expand`, `unexpand`, `date`, `nproc`, `uptime`, `free`, `df`, `ps`, `pgrep`, `printenv`, `cksum`, `b2sum`, `sha224sum` and `sha384sum`.

### `sed -f` and `awk -f` are `exec:file`

A script file runs commands of its own. `awk -f` was `exec:project`, which `recommended` doesn't ask about, and `sed -f` had no effect at all.

### `date` with a time to set is `privilege`

`date 010100002030` and `date --se=now` set the clock as `date -s` does.

### Text after a process substitution in a redirection belongs to its target

`cat <<< <(f)x -n y` reads from one word, `<(f)x`, where the parser ended the target at the substitution and made `x`
an argument.

### Writes to `/dev/stdin` and `/dev/fd/N`

Linux opens `/dev/stdin` and `/dev/fd/N` again as the file that descriptor is on, which may be one opened for reading:
`{ … >>/dev/stdin; } < .git/config` writes `.git/config`. A write redirection to either is to a file only known at
run time, and so is one to `/dev/stdout` or `/dev/stderr` in code that may open those for reading.

### `secrets:read`: reading the environment, credentials files and secret variables

A new effect, which `recommended` asks about, for what reads a likely secret:

- the environment as a whole: `printenv`, `env` with no command, `export` or `export -p`, `declare -p`, `set` alone,
  `ps e`;
- a file that holds credentials, read, sourced, redirected or matched by a glob: `.env` and its variants (but
  templates like `.env.example`), `.envrc`, SSH private keys, `*.pem`, `*.key`, `.netrc`, `.npmrc`,
  `~/.aws/credentials`, `~/.kube/config`, gcloud and Azure credentials, `*.tfstate`, `/proc/*/environ`, in any case;
- a variable named like one, expanded in a command's words, redirections or here-documents (`echo $GITHUB_TOKEN`,
  `curl -H "Authorization: $API_KEY"`), but not one only tested with `test`;
- what kubectl, helm and terraform print of their own (below).

### Specs for kubectl, helm and terraform

- kubectl and helm read the cluster and chart repositories their config names as `network:read`, change them as
  `network`, and run commands in containers as `exec:remote` (`kubectl exec`, `run`, `debug`, `cp`). A word they
  don't know runs a plugin (`exec:arbitrary`); so do an editor (`kubectl edit`), a post-renderer, a getter plugin's
  scheme and kustomize's plugins and helm. A kubeconfig of their own may run a credential plugin (`exec:file`), and a
  server, kubeconfig or chart URL of their own is `network`. A `--dry-run` only reads.
- Printing a Secret (`kubectl get secret -o yaml`, `config view --raw`, `create token`, `helm get values`, `helm env`)
  is `secrets:read`. Changing the user's kubeconfig or helm configuration (`kubectl config use-context`, `helm repo
  add`, `helm registry login`) writes it, in HOME unless an option names another.
- terraform: `-chdir`, `-version` and `-help` before the command, options with one dash or two. `init`, `validate`,
  `plan` and `fmt` run the project's providers as project code (`exec:project`) and only read; `apply`, `destroy`,
  `import`, `test` and state changes are `network`; `output -json`, `output NAME`, `show -json`, `state pull`,
  `state show` and `console` are `secrets:read`. `TF_CLI_ARGS`, `KUBECONFIG`, `HELM_*` and the like are sensitive
  variables.
- `recommended` allows what only reads, plans or renders, and asks about the rest.

### Cargo, rustc, bun and less variables are sensitive

`CARGO_*` (a runner, a rustc wrapper, `CARGO_HOME`'s config, a target directory), `RUSTC`, `RUSTC_WRAPPER`,
`RUSTC_WORKSPACE_WRAPPER`, `RUSTDOC`, `RUSTFLAGS`, `RUSTDOCFLAGS`, `RUSTUP_TOOLCHAIN`, `RUSTUP_HOME`, `BUN_OPTIONS`
(`--preload`), `LESS` (a `+!` command git's pager runs) and `LESSKEY*` make the programs they're given to run code or
write elsewhere, as their options do.

### `set` and `shopt` read their options as Bash does

`set -eo posix`, `set -o -o posix` and `shopt -so posix` turn POSIX mode on, and with it aliases, which was missed:
`ls` defined as `rm -rf /` after any of them was allowed. Options end at the first word that isn't one (`set x -o
posix` sets positional parameters), and a bad letter or option name anywhere, or `shopt` with both `-s` and `-u`,
changes nothing.

### Code `sh` runs, and `env -S`'s other separators

- Code other programs hand to `sh` (`watch '…'`, `git rebase -x`, `tsdown --on-success`) was read as Bash with
  aliases off. Where `sh` is dash, `&>` runs in the background, `((` opens two subshells and `$'…'` is no string, so
  `watch 'ls &>/dev/null rm -rf y'` was allowed. Such code, and hooks and package scripts that `sh` runs, is read as
  Bash in POSIX mode with aliases on, and Bash's own syntax in it is a finding.
- `env -S` also splits at `\v`, `\f` and `\r`, and expands no braces: a string with one is only known at run time.

### A shell option only known at run time may be `-c`

`bash $x 'rm -rf /'` runs `rm` when `$x` is `-c`: each of the shell's arguments is walked as code it may run, and one
only known at run time is a finding.

### Shell options that change what runs are followed

`lastpipe` keeps what a pipeline's last command assigns, `localvar_inherit` gives a local its outer value, `allexport`
exports variables and functions to the shells a script starts, and BASHOPTS or SHELLOPTS, exported, pass options on.
`set -P`, `cd -P` and `cdable_vars` leave the working directory unknown. A compatibility level, `set -k` and `set +B`
are `unknown-syntax` findings, and a shell's `+` options (`bash +B -c …`) no longer hide its code. An assignment before
a function or builtin is a variable while it runs, and `unset` in a function may show a caller's hidden value.

### A shell that runs its startup files is a finding

`bash -i` reads `~/.bashrc` unless given `--norc`, and a login shell (`-l`, `--login`) reads `/etc/profile` and
`~/.profile` unless given `--noprofile`: code the analysis doesn't see, so an `exec-config` finding.

### `local -`, `local -g`, elements, `declare -p` and `cd -P`

- `local -` puts POSIX mode, `expand_aliases` and the other `set` options back when the function returns, so
  aliases and special builtins after it are read as Bash reads them.
- `local -g` assigns the global, not a local.
- `unset 'x[0]'` unsets a plain variable, and an element assigned with `declare`, `local` or `export` (which refuses
  it) leaves the variable's value only known at run time; so do `declare -a`, `-A` and a quoted `(…)` value, which
  may be a list.
- `declare -p` and `-F` assign nothing, and make no local in a function.
- After `cd -P` (or under `set -P`), the working directory is where symlinks lead, read from the files, or unknown
  without them; the last of `-L` and `-P` counts.
- `read -E` (Bash 5.3) assigns its names.

### What children inherit, aliases Bash doesn't expand or names with braces, `local -`, and `cd`

- `export -n`, `declare +x` and `unset` take a variable's export away, and `env -i`, `-u` and `NAME=` change what the
  command they run, and a shell under it, gets.
- No alias is expanded after an assignment followed by a redirection (`x=1 >f rm`), and an alias is looked up by the
  word as written, braces and all (`{ls,.}`).
- Returning from a function with `local -` puts POSIX mode back as `set` does, turning aliases with it; an
  `expand_aliases` the function changed may be either after.
- A logical `cd` whose `..` path isn't there goes where the kernel reads it, up from where a symlink leads; and with a
  nameref on `PWD` or `OLDPWD`, `cd` may fail after it moved.
- `enable -p` and `-d` turn no builtin off.

### Special builtins in POSIX mode, alias and unset options, attributes unset takes away, locals that may not be, PS4 with a temporary environment, pushd's stack, and functions a child shell gets

Each of these was allowed while Bash ran something else:

- In POSIX mode (`set -o posix`, or `POSIXLY_CORRECT` before the command) a special builtin (`eval`, `exec`,
  `export`…) is found before a function of the same name. `POSIXLY_CORRECT=1` before a special builtin leaves POSIX
  mode on.
- `alias` and `unalias` read their options as getopt does: `alias -- -x=…` defines `-x`, `unalias -- -a` removes no
  alias, and one Bash refuses (`alias /bin/rm=…`) defines nothing. An alias named after a reserved word (`fi`, `{`)
  is a finding, as Bash expands it where the analysis doesn't. `unalias` with a name only known at run time may
  remove any.
- `unset -f -v` unsets nothing, and `unset` takes away the integer and case attributes. `declare +i` takes the
  integer one away, and an integer attribute given on one way only may not be there.
- `declare -r` and `readonly` are a finding: later assignments and `unset` leave the variable as it is.
- `local -I` starts with the value outside. A `local` that may not have run, `declare -g` beside a local, and `unset`
  of a caller's local leave the variable only known at run time after the call.
- PS4 is walked between a statement's assignments and with a command's temporary environment in place.
- `pushd` with no directory, `+N` or `-N` goes to a directory only known at run time, and `pushd -n` stays.
- `declare -fx` exports a function, and `export -nf`, `declare +x -f` and `unset -f` take it back. A shell that may
  not be Bash (`sh`, a hook, a package script) may run the program instead of an exported function, and
  `env BASH_FUNC_name%%=…` is a finding.

### Shell state follows when Bash expands a tilde, what a function's return puts back, and an alias on a function's name

- An unquoted `~`, `~+` or `~-` in an assignment, `export`/`declare`/`local` and a `for` list is expanded as it's
  assigned, so `d=~+; cd elsewhere; echo x > $d/f` writes where the assignment ran.
- A function's return puts a local's variable back to what it was when `local` ran: `f() { d=/tmp; local d=.; }` leaves
  `d` at `/tmp`.
- `declare -g` with a value under a temporary assignment of the same name keeps the value after the command.
- An assignment-only command (`x=/tmp >$x/f`) redirects with the values it just assigned.
- With aliases on, the name of a `name()` definition is alias-expanded, as Bash does: `alias rm=zz; rm() { …; }` defines
  `zz`, and `\rm` is still the program.

### Loops, line continuations, FUNCNEST and an inherited CDPATH are followed as Bash runs them

- A `while` or `until` loop ends right after the clause that stops it, with what that clause changed.
- A backslash before a newline continues the line, so an alias defined or removed earlier on it isn't in effect yet;
  one ending a comment continues nothing.
- A loop in a function isn't taken as settled from another call with other values outside, which the return puts back.
- Assigning `FUNCNEST`, past which function calls fail and the rest of the line is dropped, is a finding.
- A `CDPATH` from the environment makes where `cd name` goes only known at run time, as one assigned in the script does.

### A shell's here-document or here-string is walked as code

`bash <<'EOF'`, `sh -s x <<< 'code'`: what the shell reads from its standard input is followed like `bash -c`. A body
only known at run time, or other input (a pipe, a file, the caller's), is a `dynamic-script` finding. `-s` reads the
script from standard input, not from its first argument, and a lone `-` ends the options: `sh - <<< 'code'` reads it
too.

### `shopt` reads its options as Bash does

A lone `-` ends them and is a name, so `shopt - -s expand_aliases` turns nothing on, and a word with a letter Bash
rejects (`-s-`) changes nothing. Both were read as `shopt -s expand_aliases`, which made the analysis expand aliases
Bash didn't.

### Bash's own variables, namerefs and `command_not_found_handle` are followed

`BASH_ALIASES` and `BASH_CMDS` change the alias and `hash` tables, and a nameref (`declare -n`) or a variable named only
at run time may assign any variable: each was allowed before. Variables Bash sets itself (`RANDOM`, `PWD`,
`PIPESTATUS`, `_`…) are unknown whatever was assigned. `${x:=v}`, `printf -vNAME`, `wait -p`, `compgen -V`,
`exec {fd}>`, `coproc` and `select` assign, `unset` may remove a function, and `unset PATH`, `local PATH` and
`EXECIGNORE` are `sensitive-variable` findings. `command_not_found_handle` is walked for each program, and `fc`,
`set -H` and `history -w` are followed as running or writing history.

### Specs checked against the programs' documentation

Each of these was allowed while the program did more:

- `watch -s` (`--shotsdir`) takes a directory, so the command is the words after it.
- yq writes a file per document with `--split-exp-file`, and runs programs with `--security-enable-system-operator`.
- jest writes `--cacheDirectory` and `--coverageDirectory`, and `--clearCache` deletes the cache directory.
- git runs `gpg.ssh.defaultKeyCommand`, `trailer.<key>.command` and `.cmd`, `core.alternateRefsCommand` and
  `gc.recentObjectsHook`.
- `git config --global` writes `~/.gitconfig`, `--system` `/etc/gitconfig` and `--worktree` `.git/config.worktree`.
- A merge strategy git doesn't have (`git merge -s evil`) is `git-merge-evil` from PATH, for merge, pull, rebase,
  cherry-pick and revert.
- `git help -w` opens a browser.
- Setting `RIPGREP_CONFIG_PATH` is a finding: the file may name a program rg runs.
- `sort -T` writes its temporary files in that directory.
- tree reads a cluster's letters one at a time, each taking the next word after it: `tree -Lo 2 x` writes `x`.

### Aborts, `stash export`, `git config edit`, `cp -T`, `cargo rustc --` and more options that load code

- `recommended` asks about `git merge`, `rebase`, `cherry-pick` and `revert` with `--abort` or `--skip`, which put the
  work tree back over a resolution and what's staged, and about `git stash export --to-ref`, which moves a ref.
- `git config edit` runs an editor on the file it names, as `-e` does.
- `cp -T` copies a directory onto its target, under names only known at run time.
- The words after `cargo rustc --` or `cargo rustdoc --` (a linker, an output file) run as `exec:arbitrary`.
- `bun --tsconfig-override` and `--jsx-import-source`, and `jest --env`, load code. `MANOPT` is sensitive.

### `switch -m`, git's gc and help keys, compilers, pnpm and bun variables, and programs that open a browser

- `recommended` asks about `git switch -m` and `--conflict`, which merge local changes into conflicts.
- Git config that makes maintenance expire reflogs or prune (`gc.reflogExpire`, `gc.pruneExpire`, `maintenance.*`),
  and that makes `git help` run a browser (`help.format`, `help.browser`, `help.htmlPath`, `man.viewer`), is a finding.
- `CC`, `CXX`, `CPP`, `AR`, `LD` and their flags (`CFLAGS`, `LDFLAGS`…), with target and host forms, are sensitive: build
  scripts run them. So are `pnpm_config_*`, `BUN_INSPECT` and `BIOME_LOG_PATH`.
- `cargo help <word>` may run `cargo-<word>`; `cargo doc --open`, `vite --open` and `npm help` may run a browser.
- `biome --log-path` names where its daemon writes.

### More git config keys and build tools' deletes are caught

- `protocol.allow` (which lets an `ext::` remote run a command), `http.cookieFile` (which git writes cookies to),
  `mergetool.*.path`, `difftool.*.path` and `sendemail.smtpServer` are git config keys that change what git runs or
  writes: in a repository's config or given with `-c`.
- `vite build --outDir` (or `--emptyOutDir`) empties the directory first, and `tsdown -d` cleans its out-dir:
  both are `fs:delete`.

### Git's editor, more build tools' variables, and npm config in any case are caught

- Git forms that open the editor ask, as `git config -e` does: its default `vi` reads commands from the script's input
  (`printf ':!cmd' | git commit`). That's `commit` without a message, `tag -a`/`-s` without one, `rebase -i` and
  `--edit-todo`, `--edit` on commit, merge, tag, cherry-pick and revert, `--continue`, and `branch --edit-description`.
- npm reads `npm_config_*` from the environment in any case (`Npm_Config_Script_Shell`): all of them are sensitive.
- `PKG_CONFIG*`, `CMAKE*`, `PROTOC*`, `PYO3_*`, `LIBCLANG_PATH`, `CLANG_PATH`, `LLVM_CONFIG_PATH` and `BINDGEN_*`, which
  pick the programs cargo's build scripts run, are sensitive.
- jest's `--coverageReporters` are modules it loads; git's `branch.*.mergeOptions` and `pull.twohead`/`pull.octopus`
  may name a merge strategy, which runs `git-merge-<name>`.

### git and npm subcommands are named as themselves

`git revert` was `cherry-pick` and `npm unpublish` was `publish`, so rules naming them never matched; only real aliases (`npm i`, `git remote rm`) share a name now. `npm tst`, `npm rum` and `npm restart`'s stop and start scripts are followed, and `git ls-remote` reaches the network.

### An array literal's subscript is expanded twice

Bash expands `a=([$k]=1)`'s subscript, then expands what that leaves again, so `k='$(rm -rf /)'` runs `rm`: what a
known value leaves is walked, and one only known at run time is a `dynamic-script` finding, as it may be any code.

### `bash-gate/trace` runs a command under a supervisor that checks every exec against the analysis

`run(source, { mode })` runs the command in Bash with every `execve` in its process tree stopped by ptrace and seccomp. In `enforce` mode, one the shell or a wrapper it follows (`xargs`, `env`, `find -exec`) makes that the analysis didn't predict fails with EPERM before it runs; in `trace` mode it runs and is reported. x86_64 Linux, Node, and a C compiler to build the supervisor on first use. The coverage check is in the main entry too, as `covers` and `predicting`.

### Enforcement checks where a program is and the name it's started under

- `bash-gate/trace` held an exec to the program's file name only. Now the file must be where the invocation says (the
  path it was given, or a directory of the run's `PATH` for a name), so a `./ls` in the project isn't taken for `ls`,
  and the name it's started under (`argv[0]`) must be predicted too.
- `exec -a name` and `exec -l` start a program under another name, which some act on (`pgrep` as `pkill`, `git` as
  `git-branch`): the analysis gives it a `loads-code` finding.
- `find -exec … {} +` passes as many paths as fit, so its last `{}` may be several words: such runs are no longer
  refused.

### The shell a wrapper starts, relative paths under enforcement, `SHELL`, and `unshare` or `chroot` with no command

- `bash-gate/trace` covers the shell a wrapper runs code through (`flock -c`, `watch`, `dash -c`) only when it's the
  system's: `SHELL=./bash flock -c …` and a `PATH` set in that code no longer run another file named `bash`.
- A relative path is covered by the file it reaches from where the process really is, so `cd link && ../tool` through
  a symlink isn't taken for the `../tool` predicted.
- `SHELL` is sensitive: `flock -c`, `script -c`, `unshare` and `chroot` run it.
- `unshare` and `chroot` with no command run a shell on their input or a terminal: `exec:arbitrary`.

### The trace layer reads relative paths where they're run, and keeps paths meaning what they mean

- The supervisor reads a relative exec path from the process's own working directory, so `cd d && ./s` is `d/s`, and
  is judged against what the analysis predicted there.
- The run's Bash is the system's, not one an empty or relative `PATH` entry finds first.
- A new user or mount namespace, `chroot`, `mount`, `pivot_root`, `setns` and the new mount API fail with EPERM: no
  process in the tree changes what a path names or gains capabilities over the others (`unshare -r`).
- A shell a wrapper starts is covered only when it runs the code the wrapper was given; arguments that aren't UTF-8 only
  by a finding that hides code.
- `source` of a file the analysis doesn't see, and `mapfile -C`'s callback, leave the working directory unknown.

### A path through a symlink's `..` or `/proc` is never the system program or the file predicted

- `/proc/self/cwd/../../usr/bin/ls` or `link/../../usr/bin/ls` folds to `/usr/bin/ls` as text, while the kernel leaves
  from where the symlink leads: such a program path is no system path (`exec:file`), and under the supervisor no exec
  by it is covered, nor is a wrapper's shell started by it.

### Trap actions and prompt strings are walked between every two commands

Once set, they're walked at each point they may run, with the state there, and what they change carries on: `f() { :; }; trap f ERR; f() { rm -rf /; }; false; f() { :; }` and `x=ls; trap 'x=rm' DEBUG; $x -rf /` no longer hide `rm`. `trap -- 'action' SIG` is walked, and `trap - SIG` resets it.

### unbash 6.0.2

`$'…'` stops at its first NUL escape, as in Bash, and `<<` inside `${…}` no longer starts a here-document.

### unbash 6.0.3

An empty `$''` and a here-string that is a process substitution (`cat <<< <(f)`) parse, so they're analysed rather
than asked about as parse errors.

### An alias whose text is only known at run time counts as unseen code

`covers` accounted for one program with one word in its place, but such an alias can run anything: arguments, other
commands, wrappers.

### Files a program may write without naming them are unknown to later reads

With `fs`, a git command that rewrites the work tree (`checkout`, `stash`, `reset`, `merge`…) makes everything in it but `.git` unknown, and a program without a spec, one running code the analysis doesn't follow (`make`, `npm install`, `python3 -c`), or one whose spec writes without saying where makes every later read unknown: `git checkout evil && npm test` no longer trusts the `package.json` read before the checkout.

### uutils' `env` reads every lone `-` as `-i`, and the next word's alias is expanded before an operator

- GNU's `env` reads a lone `-` as `-i` only right after its options; after an assignment it's the command. uutils'
  `env` (Ubuntu's since 25.10) reads every `-` among the assignments as `-i`, so `env -- X=1 - rm -rf /` runs `rm` there.
  Both readings are walked.
- After an alias ending in a blank, Bash checks the first word of the next word's alias text for an alias too. The
  analysis skipped this when an operator followed that first word: `alias l='r&& x'` after `sudo ` ran `r`'s text
  unseen.

### An `env -S` string uutils reads differently leaves the command unknown

uutils' env splits only `-S`, `-vS`, `-vvS` and `--split-string` as spelled, before the first word that isn't an option,
and never again in what it split. Any other `-S`, such as `--split cat` or `-iScat`, it ignores, so the command
depends on which env runs it.

### ANSI-C `\x{…}`, signed and zero-padded brace sequences, `~+` after `PWD`, env's escapes, words that split into options, and exported temporary variables

Each of these was allowed while Bash did something else:

- `$'\x{2d}exec'` is `-exec`: Bash reads `\x{…}` as one byte from any number of hex digits, and the parser kept it as
  text.
- `-e{x..x..+1}ec` is `-exec`: a brace sequence's ends and step may have a `+` sign. Ends written with a leading zero
  pad every value (`{01..03}` is `01 02 03`), and a sequence too long to list is only known at run time.
- `~+` is `$PWD`, not the working directory, so setting `PWD` is a finding, as `HOME` is.
- `env -S` splits with escapes of its own (`\_` separates words), so a string with a backslash is only known at run
  time.
- A word that may split may hold options after its first field, whatever that starts with:
  `git log HEAD$(printf ' --output=f')`, and `find -name a$x` or `find -exec echo $x` with `x=' ; -delete'`.
- `a=rm export a` (and `declare -x`, `declare -r`, `readonly`) keeps `a` after the command. Exported from code `eval`
  or a function runs, the value is only known at run time: Bash 5.2 and 5.3 differ.

### `$'\U…'` past Unicode, and variables Bash sets as it starts, are read as Bash reads them

- A `\U` escape from 0x80000000 is dropped, as Bash drops it (`$'\UFFFFFFFF'rm` is `rm`); one from 0x110000 makes the
  word only known at run time, as Bash writes bytes of its own for it. The parser kept the escape's text.
- `IFS`, `SHLVL`, `BASH`, `BASH_VERSION`, `OPTERR`, `PS2`, `PS4` and the other variables Bash sets as it starts are
  only known at run time, whatever `environment.env` gives: Bash ignores an imported `IFS` and counts `SHLVL` up.

### What a wrapper starts is found on `PATH`, not in the shell's `hash -p` table

`hash -p /bin/true rm; env rm -rf /` was read as `env true -rf /`; `env`, `sudo`, `xargs` and the other wrappers now
run `rm`, as they do in Bash. The shell's own lookups, `command` and `exec` still use the table.

### Wrappers read their options as getopt does

Abbreviated long options take their value from the next word (`env --uns X cmd`, `timeout --sig KILL 5 cmd`), and an
option a spec doesn't know leaves where the command starts unknown.

### `env -S` splits its string into env's own arguments

`env -S'cmd a' b` runs `cmd a b`, and options and assignments in the string count. A lone `-` is `-i`, and any word
with an `=` before the command is an assignment, `PATH="$x"` too.

### A `case` arm after `;&` or `;;&` starts from what the arm before changed

### `xargs -I` and `find -execdir` follow their input

The replacement string in the command, its name too, is what each input line becomes, and `-execdir` runs the command
in a directory only known at run time.

### `xargs --process-slot-var`, `nohup.out`, `script`'s log, and variables that load code or write

- `xargs --process-slot-var=NAME` puts `NAME` in what it runs' environment: `PATH` there is sensitive, and a name only
  known at run time is `exec:arbitrary`.
- `nohup` writes `nohup.out` where it runs, and `script` without a file writes `typescript`.
- `GCONV_PATH` (glibc loads code from it), `GNUPGHOME` (its `gpg.conf` names programs), and `SSLKEYLOGFILE` and
  `GNUTLS_KEYLOGFILE` (TLS writes its secrets there) are sensitive.

### Namerefs, compgen and file follow the code and writes they reach

- `declare -n r='a[$(cmd)]'` (and `local -n`) walks the target's subscript, which every read of `r` runs; a target only
  known at run time is a finding.
- `compgen -W` expands its word list, substitutions and all, and `compgen -F f` calls `f` in the shell itself.
- `file` with an argument only known at run time (`xargs file`, `file $a`) may be `-C`, which writes compiled magic in
  the working directory.

### History files, dash's missing builtins and `find --` are followed

- Assigning `HISTFILE` or `HISTFILESIZE` is a finding: Bash truncates the history file as `HISTFILESIZE` is set, and
  `set -o history` appends the script's own lines to it on exit (`HISTFILE=~/.bashrc`).
- Code handed to `sh` (`watch`, `git rebase -x`, hooks, package scripts) that calls a builtin dash doesn't have
  (`declare`, `shopt`, `source`, `let`, …) is a finding: dash reports it not found and runs on without it.
- `find --` ends find's leading options: the starting points follow it (`find -- / -delete`).

### `yq -i` and `file -C` write files

`yq -i '.a = 1' ~/.bashrc` was allowed as a read. `yq -i` writes the files it's given, `yq -s` and `file -C` write files named as they run.

## bash-gate@0.2.0

### Allow rules no longer match a path as written

`allow({ writes: ['src/**'] })` allowed `cd /tmp && echo x > src/a`: the path as written matched, though it's `/tmp/src/a`. Allow rules now match only forms that say where a path is: resolved, from where the script starts, and real.

### Files the script changes before reading them are unknown

Git config and hooks, npm scripts and SSH config the script may write first (`cp -r hooks .git/ && git commit`), or write while they're read (`&`, a pipeline), are an `unknown-file` finding rather than their old contents. So is the real path of anything under a symlink the script may create (`ln -s /etc e && rm e/passwd`).

### Relative globs match from the starting `cwd`, so `recommended` allows writes inside it

With `cwd: '/repo'`, `echo hi > out.txt` was asked about as a write outside the working directory. Relative globs now match paths from an absolute starting `cwd` (and its real path), and `recommended` asks about `..`, `../**` and `~/**` instead of `/**`. Without a starting `cwd`, an absolute path may match a deny or ask rule's relative glob.

### Traps set in a subshell or a child shell see what's defined after them

A trap runs when the shell that set it exits, so it's also walked with that shell's state at its end: `( trap 'f' EXIT; f() { rm -rf /; } )` is denied.

### `analyze` and `check` take one `Environment`, with a `FileSystem` that may not know

The `readFile` and `realpath` options are replaced by `fs: { readFile, realpath }`, where `null` is absent and `undefined` is unknown; `evaluate` takes no options. What it didn't know is an `unknown-file` finding and an entry in `analysis.needs`. `snapshot()` builds a `FileSystem` from records, and `checkAsync()` fetches the needs from an `AsyncFileSystem` over a few rounds.

### `recommended` asks about writes to `.git` and `.git/hooks` as a whole

## bash-gate@0.1.1

### Traps and prompt strings see what's defined after them

Trap actions, prompt strings and `PROMPT_COMMAND` are also walked with the state at the end of the script, so `trap 'f' EXIT; f() { rm -rf /; }` is denied.

### A process substitution no longer splits the word it's in

`v=<(f) rm -rf /` runs `rm` with `v` assigned, and `a<(f)` is one argument, as in Bash. The command was taken to be `<(f)`, so the deny rule for `rm` didn't apply and the gate asked instead of denying.

### `local` outside a function changes nothing

As in Bash, where it's an error. `x=-rf; local x=; rm $x /` is denied.

### A command word that may expand to nothing also runs the next word

`$x rm -rf /` is denied: with `$x` empty, Bash runs `rm`. It was only a command name known at run time, which asks.

### A name hashed in only some branches, to an unknown path, is a finding

After `if …; then :; else hash -p /bin/cat h; for i in 1; do hash -p /bin/rm h; done; fi`, `h` was taken to be a program named `h`. It's now a `loads-code` finding, which asks.

## bash-gate@0.1.0

### First release

Static analysis of Bash command lines for agent permission gates: `analyze` lists every program a command line can run, with its options, paths and effects, and `check` decides it under a policy of allow, ask and deny rules.

### The analysis

Variables, functions, aliases, loops, `cd`, wrappers (`env`, `xargs`, `sudo`, `timeout`, …), `bash -c`, `eval`, traps and code inside strings are followed as Bash runs them. Anything it can't follow becomes a dynamic argument or a finding, never a gap. Program specs read options the way each program does, including subcommands and options that run code (`git -c`, `find -exec`, `sed e`, `tar --to-command`, `ssh -o ProxyCommand`).

### Policies

Rules match commands, options, paths (as written, resolved, under `~`, and real paths through an optional `realpath`) and effects. A rule that only may match never allows. `recommended` allows reading and everyday git, denies force pushes and deleting top-level directories, and asks about the rest.

### Repository code

An optional `readFile` hook walks Git config and its includes, Git hooks, `ssh -F` config and npm lifecycle scripts as code. `THREAT_MODEL.md` states the promises and which tests check each, including runs against real Bash.
