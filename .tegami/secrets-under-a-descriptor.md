---
packages:
  bash-gate: patch
---

### A credentials file named under a descriptor, a process's directory, or `./`

- `cat /dev/fd/3/credentials 3< ~/.aws` printed the credentials with no `secrets:read`, as did `/dev/stdin/credentials <
  ~/.aws`, `/proc/self/fd/10/credentials` and `cd ~/.aws; cat /proc/self/cwd/credentials`: the kernel reads what follows
  from the directory the descriptor is open on, or the process is in. What follows is now read as a name in a directory
  only known at run time, and a secret directory opened on a descriptor is a secret read (`grep -r . /dev/fd/3 3<
  ~/.aws`).
- In a directory only known at run time, `cat credentials` asked and `cat ./credentials`, `cat x/../credentials` and
  `cat ../credentials` didn't. `.` and `..` are folded first.
