---
packages:
  bash-gate: patch
---

### A recursive `cp` writes through symlinks in its destination, `cp -rL` reads what its symlinks lead to, and tar, curl, wget, rsync, zip and dd name more of what they do

With `fs`, `cp -r p/d .` onto a `d` that holds a symlink to `~/.bashrc` writes the file it leads to, and `cp -rL keys
copy` copies a key a symlink in `keys` leads to: both were allowed. tar reads long options by a unique prefix and its
old-style letters with their values (`tar cfI a.tar 'cmd'`), and knows `--rsh-command`, `--index-file`, `-g`, `-X` and
what changes an archive in place; curl `--libcurl`, `--stderr`, `-w '%output{f}'` and the files `@f` values read;
wget `--use-askpass`, `--config` and its cookie and log files; rsync `RSYNC_RSH`, `--write-batch` and
`--remove-source-files`; zip `--unzip-command` and `-m`; dd an operand only known at run time. An option tar, curl,
wget, rsync or zip doesn't know may run code. `TAR_OPTIONS`, `RSYNC_RSH`, `RSYNC_CONNECT_PROG`, `WGETRC`, `CURL_HOME`
and `ZIPOPT` are sensitive.
