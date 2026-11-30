---
packages:
  bash-gate: patch
---

### Node's `realpathSync` misplaces a link whose target holds `..`

The README passed Node's `realpathSync` as `fs.realpath`. It folds a `..` in a link's target before following the links
before it: with `out -> ../outside` and `lk -> out/../real`, it answers `<project>/real` where the kernel goes to
`<project>/../real`. `echo x > lk/f`, `cp a lk/f` and `cat` of a link to a key were allowed, placed in the project. The
README and THREAT_MODEL now say to pass `realpathSync.native` (or `fs.promises.realpath`), and `bash-gate/trace` uses
it. If you copied the README's filesystem, change that line.
