---
packages:
  bash-gate: patch
---

### A quoted `$` in an expansion before a line continuation

`echo "${u:-"$"\` and a newline then `("rm -rf /)"}"` runs `rm -rf /`: Bash joins the lines and reads the `$` with the
`(` after it as a substitution. It was allowed; it's now a `parse-error` finding, as a bare `$` before a line
continuation is. After `$$` (`"${u:-$$"""$"("rm -rf /)"}"`), the `"` starts no `$"…"`, so `$(` is left too: it was
allowed, and is now denied.
