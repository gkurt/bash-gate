---
packages:
  bash-gate: patch
---

### cargo's `RUSTFMT`, rustup's variables, and a dry run of `cargo add --git`

`RUSTFMT=/tmp/x cargo fmt` was allowed, and cargo fmt runs the program `RUSTFMT` names. It's now a sensitive variable,
as are `CARGO`, every `RUSTC_*` and every `RUSTUP_*` (`RUSTUP_DIST_SERVER`, from where rustup fetches a toolchain).

`cargo add --dry-run --git URL` was read as only reading from the project's own hosts, but it fetches from the URL it's
given: a dry run with `--git` or `--registry` keeps `network`.
