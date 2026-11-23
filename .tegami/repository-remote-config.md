---
packages:
  bash-gate: patch
---

### git push and fetch take the options the repository's config keeps

With `fs`, a remote's `mirror` or a `+` push refspec in `.git/config` makes `git push` `--mirror` or `--force`, and
`fetch.prune` or a `+` refspec into local branches makes `git fetch` `--force`, so `recommended` denies or asks as it
does on the command line.
