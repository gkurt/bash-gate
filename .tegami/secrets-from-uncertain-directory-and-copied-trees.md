---
packages:
  bash-gate: patch
---

### Secrets the filesystem shows, after a `cd` that may fail and in a directory just copied

With a filesystem given, two reads of a secret went unreported:

- After a `cd` that may fail (`cd src; …`, `cd src || exit; …`, `pushd src; …`) the working directory isn't known, and
  no listing was read and no symlink followed, even for an absolute path: `cd src; cat ../config/*` beside
  `config/secrets.yml`, `cd docs; cat notes` with `notes` a link to `.env`. Each read is now also judged from every
  directory the shell may be in, and from the root for a path that names its own.
- A glob into a directory the script had just copied or moved was matched against the listings from before, which
  show nothing there: `mv config cfg; cat cfg/*`, `cp -r config c2; cat c2/*`. A copy or a move (`cp`, `mv`, `rsync`,
  `install`, `ln`) of a directory that holds a secret by its listing, or whose listing isn't known, now marks what it
  writes, and a glob under that is `secrets:read`.
