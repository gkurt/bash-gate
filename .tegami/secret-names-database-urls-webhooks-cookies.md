---
packages:
  bash-gate: patch
---

### More variables named like a secret: database URLs, webhooks, cookies, encoded keys

Expanding one of these is now `secrets:read`: a database's or a queue's `…_URL` or `…_URI` (`MONGODB_URI`, `REDIS_URL`,
`POSTGRES_URL`), a name whose last word is `WEBHOOK`, `COOKIE` or `COOKIES`, a key by its encoding (`…_KEY_JSON`,
`…_KEY_PEM`, `…_KEY_HEX`, `…_KEY_DER`), and a last word that ends in `KEY` with no `_` before it (`SSHKEY`,
`PRIVATEKEY`; `MONKEY` too, but not `PUBKEY` or `PUBLICKEY`).
