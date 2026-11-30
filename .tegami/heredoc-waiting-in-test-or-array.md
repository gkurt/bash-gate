---
packages:
  bash-gate: patch
---

### A here-document read where a line ends inside `[[ … ]]` or an array

Bash reads a waiting here-document's body at the first line break, also one inside `[[ … ]]` or an array's list; the
parser read it after the `]]` or the `)`. In

```sh
cat <<! ; [[ -n x ||
!
-n y ]]
touch q
!
```

the body is empty to Bash and `touch q` runs, where the analysis took it as the body's text and allowed the script.
Such a line is now a `parse-error` finding. A test or an array closed on the line the here-document opens is as before.
