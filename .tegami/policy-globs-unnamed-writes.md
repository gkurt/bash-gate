---
packages:
  bash-gate: patch
---

### Rules match `rm -rf /*`, a program's unnamed writes, and allow `**` only under the start

A glob argument spelled as a deny rule's glob (`rm -rf /*`, `~/*`, `../*`) matches it: denied, where it asked. A
program with no spec may match a `writes` deny or ask rule (`install x ~/.bashrc` under `deny({ writes: … })` with
`default: 'allow'`). An allow rule's relative glob no longer matches paths outside the start (`**/*.log` and
`../../etc/x.log`). A read whose real path isn't known (a checkout may bring in a symlink, or the filesystem didn't
say) may read a secret.
