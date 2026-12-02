---
packages:
  bash-gate: patch
---

### A command's redirections don't see its temporary assignments

When a word of a command assigns a variable, the substitutions in its redirections are read again with what the words
assigned. They were read after the command's own assignments had been put in place, which Bash's redirections never
see (`x=a true > $x.out` writes `.out`). A harmless temporary value hid the real one:
`c=; c=echo true <<< "$($c echo m)" ${c:=touch}` was read as running `echo`, and Bash ran `touch`. They are now read
before the temporary assignments are made.
