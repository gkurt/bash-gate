---
packages:
  bash-gate: patch
---

### gawk's `/inet` files are `network`, and `/dev/fd/../environ` is the environment

gawk opens a socket for a file named `/inet/tcp/0/host/port`, an input file on its command line included, even under
`--sandbox`: `awk 1 /inet/tcp/0/example.com/80` now has `network`, and so has an operand only known at run time that
may be such a name. `/dev/fd` is a link to the process's own `/proc` directory, so `cat /dev/fd/../environ` reads the
environment (`secrets:read`). find's starting points go on past a `)` or a `,`, which find takes as paths among them:
`find . ')' /etc -delete` names `/etc`.
