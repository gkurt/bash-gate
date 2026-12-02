---
packages:
  bash-gate: patch
---

### awk's regular expressions after `$` and around a class, and a redirect on a continued line

Reading an awk program's strings and regular expressions went wrong in four places, each hiding a `system`, an
`ENVIRON` or a redirect behind text taken for a string or an expression. A `/` after `$` starts a regular expression
(`$/"/`), not a division. A `/` after a class in a bracket expression (`/[[:alpha:]/]x,/`) is still in the bracket. A
`print` carries on over a line break after a `,`, `&&`, `||`, `?`, `:` or a comment, so a `>` on the next line is its
redirect. And where the program is searched as written, a `>` anywhere after a `print` counts again, as it did before.
A `/` after `)`, `++` or `--`, and a `/` or a backslash in a bracket expression, leave the program searched as written.

`sed -e '$a\'`, an `a` with no text, is followed again.
