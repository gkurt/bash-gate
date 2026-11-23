---
packages:
  bash-gate: patch
---

### A program's name in another case or with `.exe` may match a rule for it

`GIT push --force` and `git.exe push --force` run git where the filesystem ignores case, or on Windows; a policy that
allows by default and denies `git push --force` allowed them. They may now match the rule, and are read with git's
spec. `recommended` also asks for writes to `~/Library`, `~/AppData` and PowerShell's profiles, where macOS and Windows
keep what runs at login and the agents' and editors' settings.
