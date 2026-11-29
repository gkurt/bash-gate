---
packages:
  bash-gate: patch
---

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
