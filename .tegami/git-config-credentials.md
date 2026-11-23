---
packages:
  bash-gate: patch
---

### Tokens kept in git's config are secrets

`git config --list`, `git remote -v`, `git remote get-url`, `git ls-remote --get-url`, `git var -l` and `cat
.git/config` print a token kept in a remote's URL, an `extraheader` (actions/checkout's) or a `url.<token URL>.insteadOf`.
With `fs` they're `secrets:read` where the repository's, the user's or the system's config holds one; without it,
those that print every entry are.
