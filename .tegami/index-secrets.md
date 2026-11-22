---
packages:
  bash-gate: patch
---

### A secret put in the index or a stash, and scripts in bun's own shell

`git add -f .env && git diff --cached` printed an ignored `.env`, and so did `git stash -a && git stash show -p
--only-untracked`, each allowed by `recommended`. A `git add` whose pathspec names or may match a secret file is now
`secrets:read`, as is `git stash` with `-u`/`--include-untracked` or `-a`/`--all`: `recommended` asks about `git add
.env`. `git add -A` and `git add -f .` name no file and stay as they were.

`bun run --shell=bun <script>` runs the script in bun's own shell, which the analysis doesn't walk: it was allowed where
the same script walked as sh asked. It's now `exec:arbitrary`. A script run with no `--shell` is still read as sh.
