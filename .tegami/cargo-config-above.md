---
packages:
  bash-gate: patch
---

### cargo's and rustup's configuration above the project

`cargo check` was allowed as the project's own code while a `.cargo/config.toml` in a directory above ran its
`rustc-wrapper`, a `rust-toolchain.toml` above named the cargo rustup runs, or a workspace root above brought its
members, patches and target directory. With `fs`, a cargo command has `exec:file` when a directory above where the
script starts holds a `.cargo/config.toml` or `config`, a `rust-toolchain` or `rust-toolchain.toml`, or a `Cargo.toml`
with a `[workspace]`, or when the project's manifest names its workspace root. `$CARGO_HOME`'s config under HOME is the
user's own. A harness started inside a workspace member asks for each cargo command: start it at the workspace root.
