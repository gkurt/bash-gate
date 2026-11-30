---
packages:
  bash-gate: patch
---

### A pattern after a `cd` that may have failed, and more of git's files as links

- `cd ~/.ssh; cat my*` was allowed: the directories a `cd` may have reached were checked for a plain name, not for a
  pattern. `cd ~; cd .config; cd gcloud; cat credentials.db` was allowed too, as a relative `cd` was followed one step
  from a directory already guessed; it is followed three.
- A logical `cd` whose way can't be told (a dangling link before a later `..`) leaves the shell anywhere, and a relative
  read after it asks.
- With a filesystem: a config key that names a file (`blame.ignoreRevsFile = revs.txt`) is checked where a link in the
  project leads, and `.git/info/attributes`, `.git/info/exclude` and a stopped rebase's `git-rebase-todo` and `done`
  are among git's own files that mustn't be links to another.
