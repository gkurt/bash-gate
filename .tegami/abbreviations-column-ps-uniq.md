---
packages:
  bash-gate: patch
---

### Long options by their start, and column, unexpand, strings, uniq, ps, mv and xxd as the programs read them

- `column --table .env` and `unexpand --f .env` printed the file with no read: `--table` and `--first-only` weren't in
  the specs, so each was taken for the start of an option that takes a value. Both specs now have every option, and
  for any program a long option matched by its start no longer hides the word after it: that word is its value and an
  operand too.
- `strings @list` reads the files `list` names: a read only known at run time.
- `uniq +99999999999999999999 out` writes `out`: a `+N` past `SIZE_MAX` is a file, not the old `-s N`. `_POSIX2_VERSION`,
  under which `+3` is a file too, is a sensitive variable.
- `ps e1234`, `ps ep1234` and `ps -p 1234 -oargs e` show a process's environment (`secrets:read`), as does `ps -e`
  under `PS_PERSONALITY=bsd` or `CMD_ENV=bsd`, now sensitive variables.
- `mv` and `cp` list the numbered backup (`b.~1~`) they may write, and `~` for a suffix with a `/`.
- `xxd -ps .env out` reads `.env` and writes `out`: xxd reads `-ps` as one option, not `-p -s`.
