---
packages:
  bash-gate: patch
---

### A line continuation inside quotes in backquotes

Bash joins a backquoted body's continued lines before it reads anything in it, quotes included: `` `ls 'r\`` and a
newline then `` s'` `` runs `ls rs`. The analysis read the quoted text with the line break in it.
