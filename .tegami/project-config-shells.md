---
packages:
  bash-gate: patch
---

### More of npm's, pnpm's and bun's config is read before a script is walked

A `.npmrc` key spelled with `${VAR?}` (`script-${X?}shell`), one that reads config from elsewhere (`userconfig`,
`globalconfig`), `node-options` that may load code, a `pnpm-workspace.yaml` key spelled in a YAML escape or its
`nodeOptions`, and a `bunfig.toml` `[run] shell` other than `"system"` were all allowed with the scripts walked as `sh`.
`npm start` with no start script now runs `node server.js`, as npm before 12 and pnpm do.
