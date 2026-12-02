---
packages:
  bash-gate: patch
---

### An alias right before a redirection in an alias's text

With `alias v=q q='e>' e='echo '`, Bash runs `v ls z` as `ls z > echo`: it has read the `>` before `e`'s text, so the
first word of that text is the file and the word after it is the command. The analysis read it as `echo z > ls`, and
allowed whatever `ls` was an alias for. An alias directly before `<`, `>` or `&>` inside an alias's text now asks
(`unknown-alias`). With a blank between them Bash reads the text in order, and nothing changes.
