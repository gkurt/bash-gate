---
packages:
  bash-gate: patch
---

### trace: `~+`, `~-` and `~user`, and names that aren't UTF-8 under a glob

In `enforce` mode `ls -d ~+ ~root` and `ls *` beside a file whose name isn't UTF-8 were refused, though both are
allowed and predicted. A static word that starts with `~+`, `~-` or `~user` now covers the directory Bash expands it
to, and an argument that isn't UTF-8 is covered by a word only known at run time (a glob, a variable), as long as no
text of the analysis holds a U+FFFD of its own.
