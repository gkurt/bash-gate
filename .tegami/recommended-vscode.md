---
packages:
  bash-gate: patch
---

### `recommended` asks about `.vscode/tasks.json` and `.vscode/settings.json`

A task with `"runOn": "folderOpen"` runs when the folder is opened in VS Code, and the settings name programs the
editor starts, so writing either is like writing the agent's own settings. `recommended` now asks about writes to
`.vscode/tasks.json` and `.vscode/settings.json`, in the project or a package under it, and about a directory put where
`.vscode` is. Other files there (`extensions.json`, `launch.json`) are written as before.
