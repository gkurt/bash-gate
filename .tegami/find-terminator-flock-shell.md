---
packages:
  bash-gate: patch
---

### find's `-exec` ends at a word only known at run time, `-newerXY` takes its argument, and `flock -c` runs `$SHELL`

A quoted word only known at run time may be the `;` (or the `{}` before a `+`) that ends find's `-exec`:
`find . -exec true "$(printf ';')" -exec rm -rf / \;` was allowed, and is now denied. `-newermm FILE` and the other
`-newerXY` spellings take an argument, and `-ok` and `-okdir` run on past `{} +` to `;`, as find reads them.
`flock -c` and `script -c` run their code with `$SHELL` when the environment passes one: anything but a system `sh`,
`bash` or `dash` is now a finding. The tracer reads procps-ng watch 4's `sh -c -- CODE`.
