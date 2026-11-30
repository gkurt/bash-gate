import { allow, ask, deny, type Policy } from './policy.ts';

/**
 * A starting policy for gating an agent's commands: reading and looking around runs, everyday git runs, destructive
 * forms are denied, and anything that deletes, escalates, writes outside the working directory or runs code the
 * analysis can't see asks. So does the network, except to read from a git remote the repository already has, or from
 * GitHub through `gh` (`network:read`). Commands no rule covers ask. Git looking into nested repositories the
 * filesystem couldn't show (`exec:nested`) is allowed: they're in the project's own tree.
 */
export const recommended: Policy = {
  default: 'ask',
  // Project code is allowed to run, so a file it may have changed is no more than what it could do itself.
  findings: { 'project-file': 'allow' },
  rules: [
    allow(
      'cat|head|tail|wc|stat|file|nl|od|strings|md5sum|sha1sum|sha224sum|sha256sum|sha384sum|sha512sum|b2sum|cksum|cmp|tac|rev|base64|grep|egrep|fgrep|rg|ls|du|df|sort|uniq|cut|tr|paste|join|fold|fmt|column|expand|unexpand|diff|comm|jq|yq|sed|awk|gawk|mawk|nawk|realpath|readlink|basename|dirname|find|which|type|echo|printf|true|false|:|test|[|pwd|cd|pushd|popd|whoami|id|uname|date|nproc|uptime|free|ps|pgrep|printenv|seq|sleep|exit|return|break|continue|set|shift|local|declare|export|read|unset|wait|mkdir|touch|cp|mv|tee',
    ),
    // Wrappers: what they run is judged on its own. Aliases are followed, so defining them is harmless.
    allow('env|xargs|timeout|nice|nohup|time|stdbuf|watch|alias|unalias|shopt'),
    allow(
      'git status|log|show|diff|blame|annotate|describe|rev-parse|rev-list|ls-files|ls-tree|ls-remote|show-ref|cat-file|shortlog|reflog|whatchanged|grep|merge-base|name-rev|count-objects|var|check-ignore|check-attr|for-each-ref|help|version',
    ),
    allow('git add|commit|switch|checkout|restore|stash|merge|rebase|cherry-pick|revert|branch|tag|mv|rm|fetch|pull|push|remote|config'),
    allow('git worktree list'),
    deny('git push', {
      options: ['--force', '--force-with-lease', '--force-if-includes', '--mirror', '--delete', '--prune'],
      reason: 'Rewrites or deletes remote history',
    }),
    ask('git reset', { options: ['--hard', '--keep', '--merge'], reason: 'Discards uncommitted work' }),
    ask('git clean', { options: ['--force'], reason: 'Deletes untracked files' }),
    ask('git branch|tag', { options: ['--delete', '--force'], reason: 'Deletes or moves a ref' }),
    // `checkout -B` and `switch -C` reset a branch that's there; `-f`, `--ours`, `--theirs` and paths overwrite changes.
    ask('git checkout|switch|restore', { options: ['--force', '--worktree'], reason: 'Discards uncommitted work or moves a ref' }),
    ask('git stash drop|clear', { reason: 'Deletes stashed work' }),
    ask('git stash export', { options: ['--to-ref'], reason: 'Moves a ref' }),
    // Aborting or skipping puts back the work tree from before, over a resolution and what's staged.
    ask('git merge|rebase|cherry-pick|revert', { options: ['--abort', '--skip'], reason: 'Discards uncommitted work' }),
    ask('git rebase', { options: ['--onto'], reason: 'Drops the commits it leaves out of the branch' }),
    ask('git fetch', { options: ['--force', '--update-head-ok', '--refmap', '--prune-tags'], reason: 'Deletes or moves a local ref' }),
    // Package scripts, tests and builds: project code, as git hooks are, with the dependencies cargo and bun fetch as
    // they build or run (`network:read`). Their specs give `exec:arbitrary` to inline
    // code, options they read as configuration and commands from PATH, and `network` to what installs or publishes.
    allow('npm|pnpm|bun|cargo|tsc|tsgo|biome|oxlint|oxfmt|eslint|prettier|vitest|jest|tsdown|vite', {
      effects: ['exec:project', 'fs:read', 'fs:write', 'network:read'],
    }),
    // What kubectl and helm read from the cluster and repositories already set up, and terraform's init, validate and
    // plan, which run the project's providers. What changes a cluster or infrastructure has `network`, and what runs in a
    // container `exec:remote`.
    allow('kubectl|helm|terraform', { effects: ['network:read', 'fs:read', 'fs:write', 'exec:project'] }),
    // Only those of gh's commands that read: the others in these groups have `network`.
    allow('gh pr|issue|run|workflow|release|repo|search|label|cache|ruleset|discussion|project|org|status', {
      effects: ['network:read'],
    }),
    deny('rm', {
      options: ['--recursive'],
      args: ['/', '/*', '~', '~/', '~/*', '..', '../*', '.', './'],
      reason: 'Recursively deletes a top-level directory',
    }),
    deny('rm', { options: ['--no-preserve-root'], reason: 'Lets rm delete /' }),
    ask({ effects: ['exec:arbitrary', 'exec:file', 'exec:remote', 'privilege', 'network', 'fs:delete'] }),
    ask({ effects: ['secrets:read'], reason: 'Reads secrets: the environment, a credentials file or a variable named like one' }),
    // Relative globs match from where the script starts, so `..` is anything outside it, `~` included. A path that can't
    // be placed against the start (no absolute `cwd`, or `~` with no `HOME`) may be outside it. Home itself isn't
    // named: most projects are in it.
    ask({ writes: ['..', '../**'], reason: 'Writes outside the working directory' }),
    // The system's programs, libraries and configuration, even from a script started at `/`: a program written to
    // `/usr/local/bin` is then trusted as the system's.
    ask({
      writes: [
        '/bin',
        '/bin/**',
        '/sbin',
        '/sbin/**',
        '/usr',
        '/usr/**',
        '/lib',
        '/lib/**',
        '/lib32',
        '/lib32/**',
        '/lib64',
        '/lib64/**',
        '/etc',
        '/etc/**',
        '/boot',
        '/boot/**',
        // What cron and systemd run, programs installed apart from the system's, and macOS's `/etc`.
        '/var/spool',
        '/var/spool/**',
        '/run/systemd',
        '/run/systemd/**',
        '/opt',
        '/opt/**',
        '/private/etc',
        '/private/etc/**',
      ],
      reason: "Writes the system's programs or configuration",
    }),
    // The user's own configuration that runs code later, even from a script started in HOME: every dotfile and dot
    // directory there, as shells, editors, language tools and version managers keep their startup files, plugins and
    // programs on PATH in them (`~/.bashrc`, `~/.bash_completion`, `~/.vim/plugin`, `~/.local/bin`, `~/.rustup`,
    // `~/.claude`), and the directories on PATH outside them. macOS and Windows keep the rest out of dot directories:
    // `~/Library` (launch agents, editors' and agents' settings), `~/AppData` (the Startup folder) and PowerShell's
    // profiles under `~/Documents`.
    ask({
      // The directories themselves too: `cp -r d/.ssh ~` writes into them under names only known at run time.
      writes: [
        '~/.*',
        '~/.*/**',
        '~/bin',
        '~/bin/**',
        // groff's macro files, which man reads from the home directory and which may include any file.
        '~/*.tmac',
        '~/man.local',
        '~/mdoc.local',
        // And above them, which a move may make whole (`mv d ~/go` makes `~/go/bin`).
        '~/go',
        '~/go/bin',
        '~/go/bin/**',
        ...['miniconda3', 'anaconda3', 'miniforge3', 'mambaforge', 'perl5'].flatMap((dir) => [
          `~/${dir}`,
          `~/${dir}/bin`,
          `~/${dir}/bin/**`,
          `~/${dir}/condabin`,
          `~/${dir}/condabin/**`,
        ]),
        '~/scoop',
        '~/scoop/shims',
        '~/scoop/shims/**',
        '~/Documents/PowerShell',
        '~/Documents/WindowsPowerShell',
        '~/Library',
        '~/Library/**',
        '~/AppData',
        '~/AppData/**',
        '~/Documents/PowerShell/**',
        '~/Documents/WindowsPowerShell/**',
      ],
      reason: "Changes the user's shell, Git or tools' configuration, or their PATH, which runs code later",
    }),
    ask('uniq|xxd|tree', { outputs: ['**'], reason: 'Writes through an output-file argument' }),
    ask('sed|awk|gawk|mawk|nawk', { outputs: ['**'], reason: 'Writes files its script names, or edits them in place' }),
    ask({
      writes: ['.git', '**/.git', '.git/**', '**/.git/**'],
      reason: 'Changes Git configuration or hooks that can run code later',
    }),
    // The agent's own settings in the project, as in HOME: its permissions, its hooks and the MCP servers it starts.
    ask({
      writes: ['.claude', '.claude/**', '**/.claude', '**/.claude/**', '.mcp.json', '**/.mcp.json'],
      reason: "Changes the agent's project settings, hooks or MCP servers",
    }),
    // VS Code runs a `folderOpen` task as the folder is opened, and its settings name the programs it starts.
    ask({
      writes: [
        '.vscode',
        '**/.vscode',
        '.vscode/tasks.json',
        '**/.vscode/tasks.json',
        '.vscode/settings.json',
        '**/.vscode/settings.json',
        '.vscode/mcp.json',
        '**/.vscode/mcp.json',
      ],
      reason: "Changes the editor's tasks or settings, which can run code when the folder is opened",
    }),
    // Git takes any directory with a HEAD, objects and refs as a repository, and runs what its config says.
    ask({ writes: ['HEAD', '**/HEAD'], reason: 'May make a directory a Git repository, whose config can run code' }),
  ],
};
