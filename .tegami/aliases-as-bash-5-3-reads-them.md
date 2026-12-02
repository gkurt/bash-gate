---
packages:
  bash-gate: patch
---

### Aliases as Bash 5.3 reads them

Bash 5.3 looks the next word up whenever the alias text it has just read ends in a blank, at any depth of a chain;
Bash 5.2 goes by the outermost text only. With `alias v=q q='env '` and `alias ls=cat`, `v ls z` runs `env cat z` on
5.3 and `env ls z` on 5.2. Bash 5.3 also looks up no target of `&>`, where 5.2 does after a blank-ending alias, and
stops looking at a `|`, `;` or `&`, where 5.2 goes on to the word after a quoted command. The analysis read every alias
as 5.2 does, which was a wrong allow on 5.3.

An alias is now read both ways. Where the two differ, the command is judged by what either version runs: it is allowed
only when both readings are, and denied when one is.

`bash-gate/trace` no longer refuses `env -i ls` or `command -p ls` where `/usr/bin/ls` is itself a symlink, as it is in
Ubuntu 26.04.
