---
packages:
  bash-gate: patch
---

### A read-only variable keeps its value

After `readonly x` or `declare -r x`, a later assignment, `declare x=…`, `local x=…`, `export x=…` or `unset x` fails
and leaves `x` as it was: the analysis now reads `x` with the value it had when it became read-only, where it took the
new one. `x=rm; readonly x; declare x=echo; $x -rf /` is `rm`. The `sensitive-variable` finding stays.
