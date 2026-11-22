---
packages:
  bash-gate: patch
---

### `$'…'` with `\c`, characters past ASCII, and a tilde after a quoted `:` read as Bash reads them

In `$'…'`, `\c` takes the backslash after it as its character, so `$'\c\x{41}'` is a control character and `x{41}`,
not `x41`. A `\u` or `\U` past ASCII is only known at run time, since whether Bash writes the character or the escape's
own text (`é`) isn't settled by the locale alone, and so are bytes that aren't UTF-8 (`$'\xff'`), which Bash
passes as they are. A word shaped like an assignment expands a tilde after any unquoted `:`, whatever comes before it:
`echo a='q':~/b` and `echo a="$x":~` now count as only known at run time, as `echo a=x:~/b` already did.
