---
packages:
  bash-gate: patch
---

### `/dev/stdout` after a copy of a descriptor `{fd}<` opened

`{ echo x >> /dev/stdout; } {fd}<.git/config >&10` was allowed with no write: `{fd}<` opens the file on descriptor 10,
`>&10` puts the output there, and Linux opens `/dev/stdout` again as that file, for writing. A write to `/dev/stdout`
or `/dev/stderr` is now to a file only known at run time when the script has a `{name}<` redirection or copies any
descriptor but 0, 1 and 2 (`>&10`, `>&"10"`, `>&$fd`), as it already was for `>&3` to `>&9`.
