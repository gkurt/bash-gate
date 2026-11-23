---
packages:
  bash-gate: patch
---

### `cp`, `mv` and `ln` with `-S` alone write a backup, and `ln` with one operand writes here

`cp -S .json e package && npm test` replaced `package.json` with no write recorded: `-S` alone makes a backup. `ln` with
one operand makes its link in the working directory, where the analysis had the operand itself.
