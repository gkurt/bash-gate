---
packages:
  bash-gate: patch
---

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
