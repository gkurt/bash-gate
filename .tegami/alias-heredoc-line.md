---
packages:
  bash-gate: patch
---

### An alias whose text ends a line, after a here-document opened on it

With a here-document opened earlier on the line, or before the command's name (`<<D e r`), Bash reads its body at
the first line break in an alias's text and goes on reading the alias: what it runs after was missed. That's now an
`unknown-alias` finding, as it already was for a here-document among the command's own words.
