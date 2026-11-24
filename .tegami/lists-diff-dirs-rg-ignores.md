---
packages:
  bash-gate: patch
---

### Files a list names, directories diff and file -m read, and ignore files that let rg read hidden ones

`sort --files0-from`, `wc --files0-from`, `md5sum -c` and `file -f` read files only known at run time. `diff` given a
directory compares each file in it, hidden ones too, with or without `-r` (`--rec`). `file -m` takes a `:` list of
magic files or a directory. With `fs`, an ignore file rg reads with a `!` line (`!.env`), or one the script may have
written, makes rg read hidden files.
