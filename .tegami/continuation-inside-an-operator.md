---
packages:
  bash-gate: patch
---

### A line continuation inside an operator

Bash takes a backslash and newline out before it reads an operator; the parser reads the operator first.

- `(` and `(` joined across a line are `((` to Bash: `echo='a[$(cat .env)]'` followed by a subshell written that way
  evaluated `echo` as arithmetic and ran the substitution, where the analysis saw a subshell running `echo`. The same
  for `$(` and `(`.
- `<<` and `-EOF` joined across a line are `<<-EOF`: the here-document ended at the indented `EOF`, and the lines
  after it ran as commands the analysis read as its body.
- A `$` joined to a name across a line in a here-document expanded that variable, a secret's too.

Each is now a `parse-error` finding, wherever in the code it is.
