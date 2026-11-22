---
packages:
  bash-gate: patch
---

### A callback's arguments reach builtins too

`compgen -C eval 'code'` runs `eval` with the word compgen hands it, so the word is code: the analysis walked `eval`
with no arguments and saw nothing. A builtin in code that runs with arguments appended (`mapfile -C`, `compgen -C`,
`complete -C`, a git shell alias) now gets them as a program does, and `eval` there is a `dynamic-script` finding.
