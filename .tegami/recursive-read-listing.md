---
packages:
  bash-gate: patch
---

### A directory read whole is a secret read when its listing holds one

With `fs`, `grep -r x .`, `rg` (hidden names with `--hidden`, `-uu` or a `-g` glob that picks them), `diff -r` and `git
grep --no-index` are `secrets:read` where the directory's listing, past `node_modules`, holds a `.env` or another secret
file, or a git config (in `.git`, its submodules and worktrees) that holds a credential.
