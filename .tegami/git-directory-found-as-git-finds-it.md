---
packages:
  bash-gate: patch
---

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
