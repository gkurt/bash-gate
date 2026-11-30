---
packages:
  bash-gate: patch
---

### `INPUTRC` changes what runs

`INPUTRC=~/.ssh/id_rsa read -e x` printed the key line by line in readline's errors, and a startup file with a key
bound to a macro ran a command at the first keystroke (`INPUTRC=p.rc read -e x`), both on a terminal. Setting
`INPUTRC` is now a `sensitive-variable` finding, as setting `HISTFILE` or `BASH_ENV` is.
