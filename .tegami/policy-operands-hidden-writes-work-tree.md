---
packages:
  bash-gate: patch
---

### Rules on a program's first operands, writes behind a word that may be an option, and the work tree git is given

- A rule's subcommands (`deny('docker run')`, `ask('make install')`) never matched a program whose spec has none, so
  `docker run x` was allowed. They now match its first operands, and a deny or ask rule may match them further on.
- `deny({ writes: ['/etc/**'] })` denied `curl -o /etc/x` and allowed `curl $o /etc/x`: where a word may be an option, a
  deny or ask rule on `writes` or `outputs` may match any word of a program that has an option naming a file it writes.
- An allow rule on paths no longer matches one Windows reads as another (`cp x 'src\..\..\y'` under `src/**`).
- `git --work-tree=.git/hooks switch main` writes the branch's files there: the work tree a writing git command is given
  is a write. `git submodule foreach CMD` walks CMD as the shell code it is (and has `exec:arbitrary`, for the
  variables git sets), so a rule on `git push` or `rm` sees it.
- `terraform init -backend-config=FILE` with a file outside the project (`..`, an absolute path, HOME) has `network`.
- `tar -xf` has `fs:write` as `tar xf` does; `rsync --delete`, `tar --remove-files` and `--recursive-unlink` have
  `fs:delete`.
