---
packages:
  bash-gate: patch
---

### pnpm installs before it runs where nothing is installed

With `fs`, `pnpm test`, `pnpm run` and `pnpm exec` have `network` and `fs:write` where there's no
`node_modules/.modules.yaml`, as pnpm 11 installs first, and the project's install scripts are walked.
