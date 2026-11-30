---
packages:
  bash-gate: patch
---

### A filesystem's unknown answers that were read as "nothing there"

- Where a filesystem that has `realpath` answered `undefined` for a file, three checks took that as no link: a file in
  a directory read by a pattern or recursively (`cat docs/*` with `docs/notes` a link to a key), git's own files
  (`.git/MERGE_MSG`), and a project's own `Cargo.toml` it couldn't read. Each is now a link that may lead to a secret,
  an `unknown-file` finding, or a manifest that may name a workspace. A `snapshot` of the project without the real
  paths of its links no longer allows what a complete one asks about.
- A loop of symlinks or a name too long (`ELOOP`, `ENAMETOOLONG`) made `check` throw on files a repository can hold.
  They're unknown answers now, and the command asks.
- A path under `/dev`, `/proc` or `/sys` is never read: `git config -f /dev/zero --list` had the filesystem read a
  device.
