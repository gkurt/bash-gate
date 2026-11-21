---
packages:
  bash-gate: patch
---

### Git options read as git reads them, and what they read or open

What follows a short option the spec doesn't know may be its value, and is checked as a file it may read (`git blame
-S.env f`, `git show -L1,2:.env`). `git commit -uno` is `--untracked-files=no`, not `-n`, so its hooks are followed.
`--pathspec-from-file` is a file git reads, also as a separate word (`git add --pathspec-from-file .env`). A message
taken back (`git commit -m x --no-message`), `git tag --trailer` and `git restore -p` may open the editor
(`exec:arbitrary`). `strings @file` reads the response file, and `jq --library-path env` asks, as jq before 1.8 takes
`env` for the filter.
