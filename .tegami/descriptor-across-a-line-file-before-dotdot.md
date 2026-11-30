---
packages:
  bash-gate: patch
---

### A descriptor joined to its redirection across a line, and a file before a `..`

- `awk 2\`, a newline and `>/dev/null 'BEGIN{system("…")}'` ran the program unseen: Bash joins the lines into
  `2>/dev/null`, and the parser kept `2` as awk's first word, which made the program a file to read. A number or
  `{name}` before a line continuation and a redirection is now a `parse-error` finding.
- A logical `cd l/../f/..` where `f` is a file, not a directory, goes the kernel's way as it does when `f` isn't there:
  the name before a `..` must be a directory.
- A database's URL of a kind is a secret's name too: `DATABASE_URL_UNPOOLED`, `POSTGRES_URL_NON_POOLING`.
