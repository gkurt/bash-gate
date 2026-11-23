---
packages:
  bash-gate: patch
---

### `env` and `sudo` stop reading options at an assignment

`env A=1 -uX/y echo hi` runs the file `-uX/y`: GNU env's options end at the first word that isn't one, an assignment
included. The analysis read `-u` as an option and the command as `echo hi`, and allowed it.
