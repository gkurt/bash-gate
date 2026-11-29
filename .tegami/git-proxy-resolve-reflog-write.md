---
packages:
  bash-gate: patch
---

### git's `remote.<name>.proxy`, `http.curloptResolve` and `reflog write`

`git -c remote.origin.proxy=… show HEAD~1:big` and `git -c http.curloptResolve=… log -p` were allowed with no effect:
in a partial clone, a command that reads a blob it lacks fetches it, through that proxy or from that address. Both keys
are now ones that change where git runs, as `http.proxy` is. `git reflog write` adds an entry to a ref's log: a write
under `.git`.
