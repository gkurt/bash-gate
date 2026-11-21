---
packages:
  bash-gate: patch
---

### Read an alias's text word by word, as Bash's parser does

An alias's text is now read as Bash 5.2 reads it: as input of its own, with the extra space Bash reads once at the end
of a text, a word looked up after a blank-ending text only by how the outermost text ending there ends, a quoted word
never looked up and the next one still, a `&>` target looked up, and an alias whose text is still being read left alone
only while it is. `alias v=q q='env '` then `v cat .env` was read as `echo .env` with `alias cat=echo`, where Bash runs
`env cat .env`. Text this can't follow (a comment that runs on past the command, `case`, `((`, a blank-ending text whose
lookup reaches the next command on the line) is an `unknown-alias` finding.
