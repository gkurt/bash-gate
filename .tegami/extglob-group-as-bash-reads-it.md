---
packages:
  bash-gate: patch
---

### An extglob group read as Bash reads it

The check for a `)` inside `${…}` in an extglob group looked for one with no `}` before it. A quoted, escaped or nested
`}` got past it (`[[ a == @(${x:-'}')} ]] ; cmd #) ]]`), and so did a line break. A substitution in a group did too:
Bash counts its parentheses without reading it as code, so the `)` of a `case` pattern in
`@($(case a in a) echo b;; esac)` ends the group, and what follows runs. Each group is now read as Bash reads it,
minding only quotes, backslashes and backquotes, and one that holds an expansion other than a plain `${name}`, a
backquote or a line break is a `parse-error` finding. `@(${a}|$b)`, `!(*.md)` and `+([0-9])` are as before.
