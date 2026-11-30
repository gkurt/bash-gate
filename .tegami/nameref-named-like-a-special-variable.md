---
packages:
  bash-gate: patch
---

### A nameref named like a variable Bash reads itself

`declare -n PS4=y; y='$(cat .env >&2)'; set -x; :` ran `cat .env` unseen, and `declare -n PATH=y`, `declare -n HOME=y`,
`declare -n IFS=y` and `declare -n POSIXLY_CORRECT=y` changed what runs, what `~` is, how words split and whether
aliases expand: Bash reads the variable under the nameref's name, and the programs it starts get the nameref's own
value. Declaring a nameref is now judged as assigning its name a value only known at run time.
