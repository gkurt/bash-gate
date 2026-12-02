---
packages:
  bash-gate: patch
---

### A git alias that names a git command is read as that command

With a filesystem, `git st` under `alias.st = status` is now `git status`, and `git pf` under
`alias.pf = push --force` is a forced push: before, every alias was an unknown subcommand, which asks. An alias of an
alias is followed too, and the invocation keeps the words typed as its `argv`.

The alias is followed only when every config git may read agrees on it: the system's, the user's, each repository's
it may take from the working directory, what they include (conditional includes too), and `-c`. It stays unknown with
a shell alias (`!…`), definitions that differ, a config that isn't known or that the script may have changed, a
`GIT_*` variable, an option that moves the repository (`--git-dir`), or a program `git-<name>` that is or may be on
`PATH`, which git runs first. Git's own commands, which an alias never replaces, are those of git 2.54.
