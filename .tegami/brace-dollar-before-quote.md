---
packages:
  bash-gate: patch
---

### A `$` a brace puts before a quote stays a `$`

`{$,}'s'` is `$s s` to Bash, as `$'…'` is read before braces expand; the analysis read `s s`. A `$$` there is still
the shell's PID (`{$$,}'s'`).
