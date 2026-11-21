---
packages:
  bash-gate: patch
---

### More ways of printing secrets are `secrets:read`

Reading HOME or a directory that holds it recursively (`grep -r '' ~`, `rg --hidden '' ..`, `diff -r ~ x`) reads the
credentials its dotfiles hold. A process's environment by a number only known at run time (`cat /proc/$$/environ`, `cd
/proc/$$ && cat environ`) is the environment. `declare` and `local` with options but no names (`declare -g`, `declare
+x`) list every variable. kubectl's template named in the output format (`-o go-template-file=.env`) is a file it
reads. A git pathspec is checked as the glob it is, past its magic (`git grep --no-index -e '' -- '.e*'`, `git show HEAD
-- ':(top).env'`).
