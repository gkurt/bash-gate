---
packages:
  bash-gate: patch
---

### A dashed value after a long option cut short, a colon in a git revision's commit, and `environ` from under `/proc`

- `touch ./-r && touch --ref -r ~/.bashrc` was allowed with no write: the word after a long option matched by its start
  was read again as an option, which took the real operand as its value. That word is now kept as an operand as it is.
- `git show 'HEAD^{/feat:}:.env'` and `git show 'HEAD@{10:00}:.env'` printed a secret unseen: the path was taken after
  the revision's first colon, which was the commit's own. The path after any colon is checked.
- `cd /proc/thread-self && cat ../../environ` (and `cd /proc/net && tr … < ../environ`) read a process's environment
  with no `fs`: from a directory under `/proc` or `/dev`, a file named `environ` is the environment.
