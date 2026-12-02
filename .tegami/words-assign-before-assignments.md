---
packages:
  bash-gate: patch
---

### A variable a word assigns, seen by a substitution written before it

Bash expands a command's words first, then each of its assignments, then its redirections, wherever each is in the
text. A substitution in an assignment or a redirection was read with the variables as they were before the command,
so in `c=; x=$($c -rf ~) true ${c:=rm}` the `$c` was taken for nothing, and Bash ran `rm`. The same held for a
here-string and a here-document's body, and for an assignment-only command's redirections against its own
assignments. When a command's words assign a variable, the substitutions in its assignments and redirections are now
read again with what they assigned.
