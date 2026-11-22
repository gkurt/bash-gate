---
packages:
  bash-gate: patch
---

### Follow `unset -n` and `export +x` as Bash does

`unset -n` now unsets only a nameref, as Bash does: `x=rm; unset -n x; $x -rf /` runs `rm`, where the analysis had x
unset. And `export` and `readonly` take no `+` options: Bash refuses a word like `+i` as a name and goes on, so
`export +i x=rm` assigns and exports x, and `export +x x` leaves x exported.
