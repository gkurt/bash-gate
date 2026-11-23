---
packages:
  bash-gate: patch
---

### `env` in a jq slice reads the environment

`gh pr view 1 --json title --jq '.[env:]'` was allowed: `env:` was taken for an object's key wherever it stood, but in a
slice jq evaluates `env`, and gojq's error prints the start of the environment. It's a key now only where an object's
key goes.
