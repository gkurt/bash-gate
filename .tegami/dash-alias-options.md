---
packages:
  bash-gate: patch
---

### `alias` with an option in code `sh` runs

dash defines `alias -x echo='touch m'` after it reports `-x`, where Bash refuses it: `watch` running such code ran
`touch` unseen. In code handed to `sh`, `alias` or `unalias` with an option is now a finding.
