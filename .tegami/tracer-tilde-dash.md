---
packages:
  bash-gate: patch
---

### The tracer covers a tilde Bash expands, and dash as a wrapper's shell

`covers` took `~/x` only as that text, so `ls ~` and `cat ~/f` were refused in `enforce` mode: a word with a tilde
now covers what Bash expands it to, under the run's home. `SHELL=/bin/dash flock lk -c true` ran a shell the analysis
had walked, and the tracer refused it.
