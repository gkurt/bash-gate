---
packages:
  bash-gate: patch
---

### An arithmetic assignment that Bash doesn't make, or makes to one element

- `x='b[$(cmd)]'; (( 1 || (x = 0) )); echo $((x))` was allowed: the assignment was taken as made, so `x` as a number,
  and Bash, which never got to it, ran `cmd`. The same after an error (`1/0, x = 0`), in a word Bash doesn't expand
  (`${y:-$((x=0))}`), in a `case` pattern after the one that matched, to one element (`(( a[1] = 0 ))`), and in an
  associative array's key (`h[x=0]=1`), which assigns nothing. A variable an arithmetic assignment names is a number
  after it only if it was one, or unset, before.
- `ls {a[p]}>/dev/null` evaluates the subscript `p`, which wasn't followed, and `{a['$(cmd)']}>f` runs `cmd` where the
  parser read a word and a redirection. The first is walked now; the second is a `parse-error` finding.

Cost: `s=abc; (( s = 3 )); echo $((s))` asks, where a variable holding text is assigned in arithmetic and read in it.
