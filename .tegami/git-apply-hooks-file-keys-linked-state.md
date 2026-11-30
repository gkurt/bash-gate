---
packages:
  bash-gate: patch
---

### git: the apply backend's hooks, config keys that name a file, and its own files as links

With a filesystem given:

- `git rebase --apply`, `--whitespace=fix` and `rebase.backend = apply` run `applypatch-msg`, `pre-applypatch` and
  `post-applypatch`, which weren't followed for a rebase or a pull.
- A repository's config can name a file git reads by itself and prints a line of: `blame.ignoreRevsFile`,
  `fetch.fsck.skipList`, `commit.template` (with `commit.cleanup = verbatim` the file becomes the commit's message),
  `mailmap.file`, `core.attributesFile`. One that names a file that holds secrets is now a finding, as the option on
  the command line already was a secret read.
- `.git/shallow`, `.git/info/grafts`, `.git/objects/info/alternates`, a stopped rebase's `head-name`, `BISECT_START` and
  `MERGE_MSG` are read by `git status` and `git log` and printed from in an error or a status line. One that is a
  link to another file is a finding.
