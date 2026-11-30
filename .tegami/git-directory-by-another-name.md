---
packages:
  bash-gate: patch
---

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
