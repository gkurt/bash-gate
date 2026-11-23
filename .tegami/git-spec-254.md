---
packages:
  bash-gate: patch
---

### git commit, tag, merge and cherry-pick read their options as git 2.54 does

`git commit --trailer -m a` and `git tag -a --format -m v1` open the editor (the option takes `-m`), and `git commit
--trailer --no-verify` runs the hooks; options git takes a value for are now known, and one the spec doesn't know may
take the next word. `tag.gpgSign` makes a tag with no message open the editor. `git fetch --prune` prunes by the
config's refspecs, and `--multiple` reads each remote's. `git ls-remote` with no remote prints its URL. cherry-pick's
and revert's `-s` is `--signoff`.
