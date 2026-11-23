---
packages:
  bash-gate: patch
---

### Rules match options by any spelling, effects of programs with no spec, and what's more than they name

A deny or ask rule's option matches the program's own where the command has one of that name (`deny('git', { options:
['-C'] })` denied `git -C x status` but allowed `git -C x commit`), any of its names where the spec doesn't know it there
(`npm ls -g`), and one dash or two (`terraform apply -auto-approve`); terraform's `-chdir` is an option now. An
`effects` or `outputs` rule only may match a program with no spec, as `writes` already did; a rule on `exec:file` or
`exec:project` matches `exec:arbitrary`, and one on `network:read` matches `network`. An unknown first word may be a
command for npm, cargo and gh as for git, a program found where the analysis can't say is no system program, and
program names fold their compatibility forms (`ſsh`). `recommended` guards `~/go` and the conda, perl and scoop
directories on PATH, and `terraform -install-autocomplete` writes the shell's startup files.
