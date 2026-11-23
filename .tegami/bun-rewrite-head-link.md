---
packages:
  bash-gate: patch
---

### bun's rewrite of `npm run` in scripts, and a symlinked `.git/HEAD`

bun runs a script with `npm run x` (also `yarn run`, `pnpm run`, `npx`) as `bun run x`, which runs a file or a command
from PATH: both texts are walked. A `.git` whose `HEAD` is a symlink may not be the repository git takes, so the ones
above it are followed too.
