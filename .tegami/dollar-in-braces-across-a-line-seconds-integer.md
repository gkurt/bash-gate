---
packages:
  bash-gate: patch
---

### A `$` in braces joined to a name across a line, and `SECONDS` as an integer

- `s=.env; cat {$\` followed on the next line by `,}s` read `.env` unseen: Bash joins the lines, and the braces then
  make `$s`. A `$` before a line continuation inside a word with braces is now a finding, as it is elsewhere.
- `export SECONDS; SECONDS='a[$(…)]'` ran the substitution unseen: `SECONDS` has the integer attribute, and what it's
  assigned is evaluated once a builtin has named it (`export`, `declare`, `local`, `SECONDS=1 true`). Its assignments
  are now read as an integer's may be.
