---
packages:
  bash-gate: patch
---

### A secret read by a relative name after a `cd` that may have failed

After `cd ~/.ssh;` (with `;`, not `&&`) the shell is in `~/.ssh` or still where it was, and the analysis kept neither:
`cd ~/.ssh; cat mykey`, `cd ~/.azure; cat msal_token_cache.json` and `cd ~/.kube; cat ~+/config` were allowed with no
`secrets:read`. The directories a `cd` named are now remembered, and a relative name or `~+` is checked in each of them
when the working directory is no longer known.
