---
packages:
  bash-gate: patch
---

### Variables of gawk, man, groff, gh, cargo and bun that run, read or write

Each was allowed set before a command `recommended` allows, and is now a sensitive variable:

- `GAWK_PERSIST_FILE`: gawk loads the functions and variables kept in the file, and writes it.
- `MANPATH`, `MANROFFOPT`, `MANROFFSEQ`, `MANSECT`, `MAN_*`, `GROFF_*` and `INFOPATH`: `git help` shows a page through
  man and groff, which may include any file (`.so`), run a command in unsafe mode (`-U`), or run another `troff`.
- `GH_TELEMETRY*`: the host gh reports to. `XDG_STATE_HOME`: where gh writes its state.
- `__CARGO_*`: cargo's fix mode connects to the hosts it names and runs its first word as the compiler.
- `BUN_JSC_*` and more of bun's (`BUN_TMPDIR`, `BUN_CRASH_REPORT_URL`, `BUN_TCC_OPTIONS`, …), ssh's `SSH_SK_HELPER` and
  `SSH_SK_PROVIDER`, the resolver's `LOCALDOMAIN`, `RES_OPTIONS` and `HOSTALIASES`, and Bash's `BASH_XTRACEFD`.
