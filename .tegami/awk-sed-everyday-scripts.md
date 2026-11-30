---
packages:
  bash-gate: patch
---

### Everyday awk and sed scripts that asked

- awk: a `|` in a regular expression or a string (`awk '/foo|bar/' f`, `FS="|"`), an `@` in a string, and a `>` that
  compares in another statement than a `print`, or inside its parentheses, no longer count as a pipe, a call by name or
  a file written. Strings and regular expressions are left out of the search where every awk ends them alike; where
  they may not (a `/` after `)`, `++` or `--`, a `/` in a bracket expression), the text is searched as written, as
  before.
- sed: a delimiter inside a bracket expression is followed (`sed 's/[^/]*$//' f`): a sed that ends the expression there
  is left with an unclosed `[`, and runs nothing. The text of `a`, `i` and `c` is followed to the end of its line, and
  on while a line ends in one backslash (`sed '1i header' f`); what's after it is read as commands.
