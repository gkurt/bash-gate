---
packages:
  bash-gate: patch
---

### eval's redirections are opened, and its code runs with them

`eval 'echo x' > .git/hooks/pre-commit`, `eval > ~/.bashrc` and `eval cat < .env` were allowed with no write or read:
the redirections on `eval` were dropped. They're now opened as a group's are, with no code or empty code too, and the
commands in its code write and read them.
