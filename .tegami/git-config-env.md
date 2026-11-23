---
packages:
  bash-gate: patch
---

### git's `--config-env` takes its value from the variable, and `-c key` alone is true

`true='touch x' git --config-env=core.fsmonitor=true status` ran the variable's value, read as the harmless `true`; a
`--config-env` value is now only known at run time. `git -c remote.origin.mirror push` pushes as a mirror and is denied.
