---
packages:
  bash-gate: patch
---

### `time` after a pipe and a line break in an alias, and a word joined across a line

An alias whose text starts a new line right after a `|` (`echo d | c`, with `c` a newline then `time -o file cmd`) ran
`time` as a program, which writes its output file, where the analysis read the reserved word. A word the parser ends at
a backslash and newline (`<(sort y)\` then `x`, one word to Bash) is now a `parse-error` finding.
