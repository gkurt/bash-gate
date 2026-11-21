---
packages:
  bash-gate: patch
---

### Git's `:(optional)` hooks path, a NUL in its config, OpenSSL's variables and pnpm's shell emulator

A `core.hooksPath` that starts with `:(optional)` is a hooks directory the analysis doesn't place (an `exec-config`
finding), where it was read as a directory of that name and the hooks git ran weren't followed. A config value ends at
a NUL, as git reads it. `OPENSSL_CONF`, `OPENSSL_MODULES` and `OPENSSL_ENGINES` load code into anything that links
OpenSSL (`git fetch` over ssh, node), and are `sensitive-variable` findings, as are `SSL_CERT_FILE`, `SSL_CERT_DIR`,
`CURL_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`, `NODE_TLS_REJECT_UNAUTHORIZED`, `COREPACK_*`, `BUN_CONFIG_*` and
`BUN_INSTALL*`. With pnpm's `shell-emulator` (`shellEmulator`) set, scripts run in a shell that reads them differently,
so they're `exec:arbitrary`.
