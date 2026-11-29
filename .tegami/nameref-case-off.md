---
packages:
  bash-gate: patch
---

### A case attribute taken away through a nameref

`declare -u x; declare -n r=x; declare +u r; x=-c; git $x core.fsmonitor=… status` was read as `git -C …`: the
`+u` goes to `x`, which the analysis kept upper-casing. An attribute taken away from a name that may be a nameref
(`+u`, `+l`, `+c`, `+i`) is now a finding, as one given to it already was.
