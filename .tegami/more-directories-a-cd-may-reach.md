---
packages:
  bash-gate: patch
---

### More of the directories a `cd` may have reached

A relative read is checked in the directories a `cd` named once the working directory is no longer known, and several
ways of naming one were missed: a relative `cd` from a directory already unknown (`cd ~; cd .ssh; cat mykey`), a
pattern (`cd ~/.ss?`), `cd -` with `OLDPWD` set, a variable's name under `cdable_vars`, and a directory put on the stack
with `pushd -n` and gone to with `popd`. Each is remembered now; past 32 directories the shell may be anywhere, and a
relative read asks.
