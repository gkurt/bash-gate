---
packages:
  bash-gate: patch
---

### Tokens kept in git's config are secrets

`git config --list` (`--name-only` too), `git remote -v`, `git remote get-url`, `git ls-remote --get-url`, `git var -l`,
a ref format's `%(push:remotename)`, and reading a git config (`cat .git/config`, `.git/modules/*/config`, `.gitmodules`,
what the config includes or where `~/.gitconfig` really is, `cat .git/conf*`) print a token kept in a remote's URL, an
`extraheader` (actions/checkout's) or a `url.<token URL>.insteadOf`. With `fs` they're `secrets:read` where the config
holds one; without it, those that print every entry are.
