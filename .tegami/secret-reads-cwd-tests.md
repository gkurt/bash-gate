---
packages:
  bash-gate: patch
---

### More secret reads: a lost working directory, implicit paths, links, tests stepped through

`cd ~/.aws; cat credentials` (the `cd` may fail, so the directory isn't known), `cd ~ && grep -rn password` and
`rg token` with no path, `cp -a .env x`, `cat awsdir/*` through a symlinked directory, `ps -auxe` (procps' BSD
fallback), `shopt -s dotglob; cat ~/*`, `cat ~/.netrc.bak` and `jq -n '$ ENV'` were allowed while printing a secret.
So was a loop recovering a secret one character at a time with `[[ $TOKEN == "$p$c"* ]]`, `case` or `[ "$T" = "$g" ]`.
