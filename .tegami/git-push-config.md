---
packages:
  bash-gate: patch
---

### Git: cherry-pick's output file, `--shallow-file`, dry-run pushes elsewhere, and push refspecs from `-c`

`git cherry-pick` and `git revert` take the log's `--output=<file>`, which they empty: it's a write. `git
--shallow-file <file>` prints the file's first line in its error, so it's a read. `git push -n` to a URL, a path, or a
remote that `-c` config may place keeps `network`: a dry run still reaches the repository and runs its receive-pack.
`git -c remote.origin.mirror=true push` and `-c remote.origin.push=+main` are read as `--mirror` and a forced refspec, so
`recommended` denies them as it does the options.
