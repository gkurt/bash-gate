---
packages:
  bash-gate: patch
---

### A quoted `${…}` that may be several words, secret globs with `**`, ranges and backups, and GLOBIGNORE

`find . -name "x${u:-${a[@]}}"` with `a=(q -exec …)` was read as one word: a quoted expansion through `!` or holding an
`@` (`"${!r}"`, `"${!prefix@}"`, `"${1+$@}"`) may now be several. A glob reads a secret when `**` stands for no
directory (`.a*/**/credentials`), when a range holds more than its bounds' case (`id[A-z]rsa`), when it may match a
backup (`id_rsa.*`, `.aws/credentials.bak`), and, with `fs`, when its listing shows it matching one (`cat *` beside
`id_rsa`). Setting GLOBIGNORE is sensitive, since emptying it leaves dotglob on; a temporary assignment's value no
longer takes the variable's case attribute; and a `'$'` in a quoted `${…}` no longer hides a substitution after it.
