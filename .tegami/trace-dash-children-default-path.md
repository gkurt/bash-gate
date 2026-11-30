---
packages:
  bash-gate: patch
---

### `bash-gate/trace`: what dash starts, and a search with no `PATH`

- `dash -c 'ls'` had its `ls` refused in `enforce` mode: the tracer saw through dash as it does `bash` and `sh`, and the
  coverage check didn't, so dash's children were matched against the wrong predictions. Both now see through it.
- `env -i ls`, `env -u PATH ls` and `command -p ls` were refused where the run's `PATH` has no `/bin` (Fedora's
  `/usr/local/bin:/usr/bin`): with no `PATH`, glibc and Bash search `/bin:/usr/bin`. A file found in one of those is
  accepted when it is the same file as one in a directory of the run's `PATH`.
