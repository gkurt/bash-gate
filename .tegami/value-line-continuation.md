---
packages:
  bash-gate: patch
---

### A variable's name across a line continuation in an assignment's value

`x=$z\`, a newline and `s` stores `$zs`; the analysis read `$z` and the text `s` in assignments, `declare`, `export`,
`local`, `alias` and `[[ -v ]]`, so `zs=rm z=l` then `x=$z\`⏎`s; $x -rf ~` was allowed as `ls -rf ~`. And `$'\c'`
before a character past ASCII is only known at run time: Bash reads it by its first byte.
