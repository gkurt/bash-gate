---
packages:
  bash-gate: patch
---

### Write rules match the spellings Windows and macOS take for the same file

A rule that may match a path (`ask` and `deny`) now ignores case in the glob as well as in the path (`~/library/launchagents`), and
tries the path as Windows names the file: `\` as `/`, a name without the dots, spaces or NTFS stream it ends in
(`.git./config`, `.git ::$INDEX_ALLOCATION`, `.mcp.json.`), and a drive letter (`C:/Users/u/.bashrc`) as a path that
may be anywhere. `matchRule` reads a first word git doesn't know as a command that may be any, since it may be an alias:
`deny('git push')` may match `git p --force`.
