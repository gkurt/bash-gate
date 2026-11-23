---
packages:
  bash-gate: patch
---

### A name only known at run time is judged by the end Bash leaves it

`cat "${NETRC:-${HOME}/.netrc}"`, `cat ${u:-.env x}a.txt`, `cat $((1))$(cat f)` and `cat "$d/gh/hosts.yml"` were
allowed. The known end of such a name is now read from the parsed word: nested and quoted braces end no expansion, an
unquoted expansion that may split leaves nothing known, arithmetic no longer hides the rest of the word, and a known end
may be a credentials file's under any directory. `cat $name.ts` and `cat "$d/config"` now ask.
