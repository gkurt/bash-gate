---
packages:
  bash-gate: patch
---

### More secret files, Windows spellings of them, and curl's options by either name

- Files further down in `~/.kube` and `~/.ssh` (`~/.kube/configs/prod.yaml`, `~/.ssh/keys/github`) weren't secrets:
  only the first level was matched.
- `.env.`, `.env::$DATA` and a name with a blank after it are the file itself on Windows, and weren't matched.
- `.env-production`, `.env_local` and `prod.env` are `.env` variants; `example.env` and `.env-example` are templates.
  Also new: `~/.config/containers/auth.json`, `~/.config/helm/registry/config.json`, `~/.gemini/oauth_creds.json`,
  `~/.bundle/config`, pip's `pip.conf`, `~/.nuget/NuGet/NuGet.Config` and `~/.mylogin.cnf`.
- A rule on curl's `-k` didn't match `--insecure`, nor `--proxy` `-x` (and so for `-H`, `-u`, `-L`, `-d`, `-X`): the
  spec listed each name apart.
- `kubectl cp pod:/x /etc/x` names the local file it writes, and the one it reads.
- `secrets:print`: `${TOKEN:0}`, `${TOKEN:0:${#TOKEN}}` and a replacement that isn't a mask (`${TOKEN/#/}`) print the
  secret whole.
