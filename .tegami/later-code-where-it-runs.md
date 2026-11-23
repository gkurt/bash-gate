---
packages:
  bash-gate: patch
---

### Traps and prompt strings run in the function they fire in

`PS4='$(local c=rm; $c -rf /)+ '` set outside a function and expanded under `set -x` in one was walked with `local`
doing nothing, and allowed. Code set to run later is now walked in the function it runs in. A trap reset in a function
(`trap - DEBUG`, `RETURN`, `ERR`) is put back as it returns, as Bash does.
