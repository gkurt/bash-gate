---
packages:
  bash-gate: patch
---

### `bash -c - 'code'` runs the code after the dash, and a traced script can't stop its tracer

A lone `-` ends a shell's options, so `bash -c - 'rm -rf /'` and `sh -ec - '…'` run the word after it: the analysis
took the dash for the code and reported a program named `-`. `bash-gate/trace` now starts the supervisor in a session of
its own, so a script that stops its process group (`kill -STOP 0`, `suspend -f`) no longer stops the caller, whose
`timeout` ends the run.
