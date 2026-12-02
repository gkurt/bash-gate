---
packages:
  bash-gate: patch
---

### `declare` with a subscript in a word only known at run time

`declare "a[$x]=1"` expands the subscript, so code in `$x` runs. The analysis checked the subscript only in a word it
knew whole. A subscript that goes on into a run-time value is now a `dynamic-script` finding, and one written before a
run-time value (`declare "a[\$(ls)]=$x"`) is walked as code. Both commands asked before, for the word itself, so no
verdict moves from allow.
