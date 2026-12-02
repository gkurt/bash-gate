---
packages:
  bash-gate: patch
---

### unbash 6.0.5

The parser is now unbash 6.0.5, which reads operators and keywords joined across a backslash-newline as Bash does, and
no longer reports a process substitution after `&>` or `&>>` as a parse error. No verdict moved in the tests: a
continuation between two operator characters still asks.
