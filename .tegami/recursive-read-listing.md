---
packages:
  bash-gate: patch
---

### A directory read whole is a secret read when its listing holds one

With `fs`, `grep -r x .`, `rg` (`--hidden` for hidden names), `diff -r` and `git grep --no-index` are `secrets:read`
where the directory's listing, past `node_modules`, holds a `.env` or another secret file, or a `.git` whose config holds
a credential.
