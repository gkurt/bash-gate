---
packages:
  bash-gate: patch
---

### `git help` printing a file through groff's macro files in the home directory

`git help log` and `git log --help` show the page with man, whose groff reads `an.tmac`, `man.local` and other macro
files from the home directory. One of them may include any file by its absolute path (`.so /home/me/.ssh/id_rsa`),
and the page then prints it. From a working directory that is the home directory, writing such a file and running
`git help log` were both allowed. `recommended` now asks about writes to `~/*.tmac`, `~/man.local` and `~/mdoc.local`,
and with `fs`, `git help` and `git <command> --help` are an `exec-config` finding when one of those files is there or
the script may have written it.
