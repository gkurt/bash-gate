---
packages:
  bash-gate: patch
---

### A `)` inside `${…}` in an extglob group hid the rest of the line

Bash ends an extglob group (`@(…)`, `!(…)`, `+(…)`, `*(…)`, `?(…)`) at the `)` that balances it, also one inside a
`${…}`; the parser read on to the `}`. So in

```sh
[[ a == @(${x:-)} ]] ; rm -rf ~ #) ]]
```

Bash runs `rm -rf ~`, which the analysis took into the pattern, and the line was allowed with no command known. The
same after `shopt -s extglob` outside a test. A `)` inside `${…}` or backquotes after an extglob opening is now a
`parse-error` finding.
