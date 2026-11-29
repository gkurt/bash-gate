---
packages:
  bash-gate: patch
---

### Writes a spec didn't name: under `-C`, `git clone` and `init`, `gawk -i inplace`, `curl -O` and `wget`

For policies with rules on `writes` or on `fs:write` and `fs:delete`:

- A path a program is given after it changes directory (`git -C ../x config --file f`, `git -C ../w archive -o x.tar`,
  `bun build --cwd ../x --outdir o`) was placed against where the script runs. It's now placed where the program is,
  and only known at run time when that directory is. `--git-dir` is a write for a git command that writes.
- `git clone URL DIR` writes `DIR` (or the directory named after the repository), `git init DIR` writes `DIR` (`.git`
  with none), and `--separate-git-dir` is a write for both.
- A git command the spec doesn't have (`git bundle create`, `checkout-index --prefix`, `pack-objects`) may match a
  deny or ask rule on `writes`, `outputs` or `effects`, as a program with no spec does.
- `git branch -d` and `git tag -d` have `fs:delete`, and making, moving or copying one `fs:write`.
- `gawk -i inplace` writes the files it's given; `curl -O` and `wget` write a file named as the URL's last part is.
- `cargo login` has `fs:write`, and `cargo logout` `fs:delete` too.
