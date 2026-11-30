---
packages:
  bash-gate: patch
---

### A substitution after an assignment on the same command

Bash makes each assignment before it expands the next, so in `c=ls; c=rm x=$($c -f victim)` the substitution runs
`rm`. The analysis walked every substitution of a command with the values from before it, reported `ls`, and allowed
the line. The same for `f=notes.txt; f=.env x=$(cat $f)`, which read the secret, for assignments before a command
(`c=rm x=$(…) true`), and for the here-string or here-document of a command that only assigns. Those substitutions are
walked again with the earlier assignments made; what they would have run with the old values is still reported too.
