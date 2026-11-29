---
packages:
  bash-gate: patch
---

### Operands after an option, awk's words after its program, and more spellings of a cargo workspace

- `allow('docker ps')` allowed `docker -H ps run --privileged x`, which runs `run`: with no spec, the option's value was
  read as the first operand. An allow rule on a program's first operands no longer matches with an option before them,
  and a deny or ask rule matches its operands in order with other words between (`docker compose -f a.yml down`).
- A rule on `writes` or `outputs` missed `curl "-o$p" URL`, `sort "$o" in` and `git archive "--output=$p" HEAD`, where
  a word only known at run time may be the option and its value in one. For a program with an option that writes, and
  for `find`, such a word may name any file.
- `touch ./-v && awk 1 -v .env` printed `.env` under `recommended`: awk's options end at its program, and the words
  after it are the files it reads, whatever they start with.
- `TAR -C sub -cf ../.bashrc .` (tar by another spelling of its name) had its archive placed under `sub`: tar opens
  it from where it started, under any name its spec has.
- A cargo workspace root above the project is also found written as `workspace.members = […]`, `workspace = { … }` or
  under a quoted key, a manifest's own `workspace = "…"` inside an inline table, and above where the project really is
  when it's reached through a symlink.
- `recommended` asks about writes to `.vscode/mcp.json`, which names the MCP servers the editor starts.
