---
packages:
  bash-gate: patch
---

### bun's scripts are read as Bash too, `time` in code dash runs, and git's `tar.<format>.command`

bun runs package scripts with `bash -c` where bash is on PATH, which expands no alias and finds a function before a
special builtin: `"eval() { git push --force origin main; }; eval echo ok"` was allowed. They're now walked both ways.
`time` in code `sh` runs is a finding (dash runs the program, which writes its `-o` file), and `tar.<format>.command`
is code git runs for `git archive`. The tracer reads a wrapper's `-c` only right after its file (`flock f -c CODE`).
