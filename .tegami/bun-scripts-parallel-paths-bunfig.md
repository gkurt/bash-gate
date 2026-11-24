---
packages:
  bash-gate: patch
---

### bun's parallel scripts, paths before scripts, bunfig preloads, and the git `--changed` runs

`bun run --sequential lint b` ran the script `b` unseen, read as an argument to `lint`: `--parallel` and `--sequential`
now run each name or glob as a script, and pnpm a `/regex/` every script it matches. `bun run ../c.ts` runs the file
before a script of that name, and `bun run -` its input. A `bunfig.toml` `preload` (or `[test]` `root`) leading out of
the project is `exec:file`. `bun test --changed` and `bun fmt --staged|--changed` run git, whose config is followed.
bun's rewrite of `pnpm dlx` to `bun x` is walked, and `git read-tree`, `checkout-index` and `merge-file` rewrite the
work tree.
