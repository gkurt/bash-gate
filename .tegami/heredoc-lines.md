---
packages:
  bash-gate: patch
---

### A here-document's lines are joined before its substitutions are read

With its delimiter unquoted, Bash joins a here-document's lines at a backslash and a newline before it reads anything
in them, quotes included, and `<<-` then removes each joined line's leading tabs. `cat <<EOF` with
`$(cat $'.en\`⏎`v')` in it was allowed, where Bash reads `.env`. The text Bash reads is now walked instead.
