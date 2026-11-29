---
packages:
  bash-gate: patch
---

### More variables named like a secret

A variable with a word `PASS`, `DSN` or `JWT` (`DB_PASS`, `SENTRY_DSN`), or ending in `KEY_BASE64`, `KEY_B64`,
`DATABASE_URL`, `CONNECTION_STRING` or `WEBHOOK_URL`, is one that holds a credential: expanding it is `secrets:read`,
so `echo "$DATABASE_URL"` asks under `recommended`.
