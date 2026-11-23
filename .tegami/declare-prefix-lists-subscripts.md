---
packages:
  bash-gate: patch
---

### `declare`'s temporary values, quoted lists and nested subscripts, and getopts' OPTARG

`X=rm; X=ls declare -gx X; $X -rf /` and `f() { X=ls declare -x X; }; X=rm; f; $X -rf /` were allowed, reading `ls`:
`-g` with no value keeps no temporary value, and a function's own `declare` makes a local that keeps nothing.
`declare -a 'B=($(rm -rf /))'` runs what the quoted list holds, process substitutions too (`'B=(a<(rm -rf /)b)'`), and `declare 'a[c[0]]=v'` (also before a command in an
alias's text) assigns an element. `getopts` sets OPTARG and OPTIND, through a nameref if either is one.
