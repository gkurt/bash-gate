---
packages:
  bash-gate: patch
---

### `covers` and `predicting` match words that may split without backtracking

Matching a process against an invocation with many words that may split (`cmd $x $x $x … Z`) tried every way to share
the process's arguments among them. With 11 such words and 40 arguments, an allowed script kept `bash-gate/trace` busy
past its `timeout`, with the traced processes held at their exec. The match is now one pass per word.
