---
packages:
  bash-gate: patch
---

### awk: a `/` after `case`, `length` or `getline`, and mawk's blanks

Awks disagree on a `/` in three more places, and the reader took one side: after `case`, a keyword to gawk but a
variable to mawk, to `gawk --posix` and in a namespace (`foo::case /2; system("…"); z = 1/ 1`); after `length` with no
parentheses, an operand to gawk and not to mawk; and after a vertical tab or a form feed, which mawk skips as blanks.
Each hid a `system` call, a redirect or `ENVIRON` in what was taken for a regular expression or a string. A program
with a `/` after `case`, `length` or `getline`, with a character outside a string that isn't printable ASCII, or
with a `/` at a line's start inside parentheses, is now searched as written.
