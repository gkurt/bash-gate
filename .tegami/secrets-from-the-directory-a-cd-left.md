---
packages:
  bash-gate: patch
---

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
