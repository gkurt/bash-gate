---
packages:
  bash-gate: patch
---

### The environment through a descriptor, an escaped TOML key, and names a URL doesn't give

- `cat /dev/fd/3/environ 3< /proc/self` printed the environment unseen. A file named `environ` under any name in
  `/proc` or `/dev` is the environment.
- A workspace root above the project written `["workspace"]` was missed, so `cargo build` ran its build scripts
  as the project's own. A manifest with an escape in it may have the key.
- `curl -O` with `{a,b}` or `[1-3]` in the URL writes a file for each, and `--url` names one as an operand does; `wget
  -i`, `wget -r` and a URL with a query write names the URL doesn't give. Each is a write only known at run time.
- `git clone` takes blanks and control characters out of the directory's name and adds `.git` with `--bare`.
- gawk's `inplace` is also seen as `-f inplace.awk` and `--load=inplace`, and a word only known at run time may be
  awk's `-iinplace` under a rule on writes.
