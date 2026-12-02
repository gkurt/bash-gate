---
packages:
  bash-gate: patch
---

### Writes into a git directory through a symlink, from a subdirectory, and with any `HEAD` git takes

The check on writes that land where git reads config and hooks under another name than `.git` missed five roads, each
an allow after which git ran the file written:

- A `HEAD` git takes but the check didn't: `ref:refs/heads/main` with no space or a tab, a hash in capitals, and a
  `HEAD` that is a symlink to a branch with no file (an `unknown-file` finding, as it has nothing to read).
- A working directory reached through a symlink, where the included config file and the linked hooks directory were
  compared by a path that never matched. A write is now judged as written and by where it really lands.
- A second symlink into the directory `.git/hooks` links to.
- The `hooks` link of a git directory a `.git` file or `commondir` names.
- A working directory below the repository's: the repository is now the one git finds from there up.
