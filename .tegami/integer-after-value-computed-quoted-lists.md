---
packages:
  bash-gate: patch
---

### Arithmetic on a value given the integer attribute later, on a computed variable made ordinary, and in a quoted list's subscripts

Four ways a substitution ran unseen, each allowed:

- `y='a[$(cmd)]'; declare -i y; : $((y))` (and `y=y`, `${a[y]}`): the attribute leaves the value as it is, and
  arithmetic evaluates it. Such a variable is no longer taken for a number.
- `unset SECONDS; SECONDS='a[$(cmd)]'; : $((SECONDS))`, and `local LINENO=…`: unset or made local, a variable Bash
  computes is an ordinary one. Both are findings. `BASH_MONOSECONDS`, which Bash 5.2 doesn't compute, is read as any
  variable.
- `x='b[$(cmd)]'; declare -a 'a=([x]=1)'`: a quoted list's `[x]=` is arithmetic, and is now walked.
- `alias -p name=value` with no alias defined defines nothing in Bash 5.2: the alias is one that may be defined.
