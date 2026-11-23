---
packages:
  bash-gate: patch
---

### An expansion error may skip the rest of its line, and `enable NAME` loads a shared object

Bash skips the rest of a line when an expansion fails (`$((1/0))`, `${x:1:-5}`, a bad `${!x}`) or a read-only variable is
assigned (`UID=0`): `UID=0; rm() { :; }` on one line and `rm -rf ~` on the next was allowed, though `rm` was never
defined. What follows such a place may now see the shell as it was there, and Bash's own read-only variables are
read-only to the analysis too. `enable` of a name that is no builtin loads one from a shared object (`loads-code`).
