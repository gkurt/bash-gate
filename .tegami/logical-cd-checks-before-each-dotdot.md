---
packages:
  bash-gate: patch
---

### A logical `cd` with a directory missing before a later `..`

With a symlink `l` to `../outside/deep` and no `deep` in the project, `cd l/../deep/.. && echo x > f` wrote `outside/f`
while the analysis kept the script in the project, and `git status` after it read the other repository's config. Bash
looks for the directory before each `..`, and when one isn't there it changes directory as the kernel reads the path,
up from where the symlink leads; only the folded path as a whole was looked for. Each directory before a `..` is now
looked for too, and without a filesystem such a path leaves the directory unknown.
