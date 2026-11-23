---
packages:
  bash-gate: patch
---

### Arithmetic reads the variables Bash sets itself

`: 'a[$(rm -rf /)]'; (( _ ))` was allowed: arithmetic took `_`, `BASH_REMATCH`, `OSTYPE`, `TERM` and the other variables
Bash sets as unset, where it evaluates their values, subscripts and all. They're now only known at run time, but for
those Bash keeps numbers (`OPTIND`, `SHLVL`).
