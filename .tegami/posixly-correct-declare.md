---
packages:
  bash-gate: patch
---

### `declare POSIXLY_CORRECT` with no value changes POSIX mode

Bash leaves POSIX mode (turning `expand_aliases` off) on `declare POSIXLY_CORRECT`, and enters it on `declare -a
POSIXLY_CORRECT`, which made an alias of `rm` predicted as what it named. Both are unknown after it now. `hash NAME`
for a name a function or builtin has leaves a `hash -p` path in place, which is now only known at run time.
