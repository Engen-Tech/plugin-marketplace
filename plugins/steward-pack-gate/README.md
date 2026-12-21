# steward-pack-gate

steward-pack-gate makes sure that an agent reviews its changes against the stack packs your repo names. A stack pack is a skill named `<topic>-stack-pack` with a short checklist of rules.

The gate notices changed files when the agent ends a turn. If nobody has reviewed that version, it sends the agent back to do the review. It can also hold commands, such as a push or a deploy, until the review is done. It works in any folder, with or without git.

It runs on Claude Code, Codex, GitHub Copilot and pi.

It is optional twice: you install the plugin, and a repo switches it on with a file. Nothing happens in a repo without that file.

## Install

The plugin installs from the Engen-Tech marketplace, [Engen-Tech/plugin-marketplace](https://github.com/Engen-Tech/plugin-marketplace). It needs `python3` on PATH. Install the stack packs that your gate file names as well.

Claude Code:

```
claude plugin marketplace add https://github.com/Engen-Tech/plugin-marketplace.git
claude plugin install steward-pack-gate@engen-tech --scope user
```

If you use several `CLAUDE_CONFIG_DIR` profiles, install once per profile.

Codex:

```
codex plugin marketplace add Engen-Tech/plugin-marketplace
codex plugin add steward-pack-gate@engen-tech
```

Codex runs the hooks only after you trust them:

1. Start an interactive session and trust the three hooks with `/hooks`.
2. In a repo with a gate file in `hard` mode, ask for a small edit to a gated file and tell the agent not to review it. The finish must be blocked. If it goes through, the gate is not running.
3. Do both steps again after each update of the plugin.

Until the hooks are trusted there is no gate, and `codex exec` gives no warning.

GitHub Copilot:

```
copilot plugin marketplace add Engen-Tech/plugin-marketplace
copilot plugin install steward-pack-gate@engen-tech
```

pi gets it with the marketplace package: `pi install git:github.com/Engen-Tech/plugin-marketplace`.

## Switch it on in a repo

Add `.steward/pack-gate.json` and commit it:

```json
{
  "mode": "hard",
  "packs": {
    "python-stack-pack": { "files": ["**/*.py", "!vendor/**"] }
  },
  "before": ["git push", "gh pr create", "./deploy.sh"]
}
```

- **`mode`**: see the table below.
- **`packs`**: the packs that gate, each with its files. A pack name is lowercase, ends in `-stack-pack` and has at most 64 characters. `*` and `?` stay within one folder name, `**` crosses folders (`**/` matches any depth including none), and `!` excludes. Exclude generated files here. `.git`, `.steward` and common dependency and cache folders never match.
- **`before`** (optional): commands that must wait for the review. They need a shell call of their own, with at most a `cd` before them. A call that the gate cannot read, for example because a quote is never closed, is denied when it holds all the words of such a command.

The gate file that counts is the nearest one at or above the changed file. An invalid file blocks one finish with the cause; until you fix it, that folder is not gated.

| | `soft` | `hard` |
|-|-|-|
| End of a turn | Asks once for each new version of a file | Asks at the end of every turn until the files are settled, at most three times in one turn |
| `before` commands | Never denied | Denied while a gated file is open |

## What the agent does

The block message holds the commands, and the `pack-review` skill holds the steps. The agent takes a ticket with `review`, gets a verdict for every rule, and writes them down with `record`. A broken rule is not recorded: it has to be fixed or declared as an override with a reason.

A review covers the content, not the path. A renamed file, or reviewed work that arrives in another folder on the same machine, is not asked about again. Any edit is a new version.

## Ways past it

- **`pause`** lets one finish through, for unfinished work or a question. `before` commands stay denied.
- **`accept`** settles a version without a review, for a change that is not the agent's own or a pack that is not installed.
- **Background agents** on Claude Code: the finish goes through while they run.

Each finish that goes through with open files shows you one line with the files and the reason. `codex exec`, `pi -p` and GitHub Copilot do not show that line, so the agent is also told to say it in its reply.

To switch the gate off on one machine, write `off` to `<config>/steward-pack-gate/gate`:

```
mkdir -p ~/.claude/steward-pack-gate && echo off > ~/.claude/steward-pack-gate/gate
```

`<config>` is `$CLAUDE_CONFIG_DIR` or `~/.claude` on Claude Code, `$CODEX_HOME` or `~/.codex` on Codex, `$COPILOT_HOME` or `~/.copilot` on GitHub Copilot, and `$PI_CODING_AGENT_DIR` or `~/.pi/agent` on pi. Without that file, the environment variable `STEWARD_PACK_GATE` (`on` or `off`) counts. The default is on.

## Limits

- The gate takes the agent's word for the review. It stops a forgotten review, not a forged one.
- It checks agent sessions only: not your own edits and pushes, CI, or merges on a forge.
- A new session starts from the files as they are. Unreviewed changes from an earlier session are not asked about.
- A session answers for the folder it runs in and for gated folders that its edits and shell commands name. A folder reached only through a script or a variable is not noticed.
- `before` does not see a command inside a script, a variable, `bash -c`, `$((...))` or a `case` within `$(...)`. An edit made inside the command's own `$(...)` is not seen either. It checks the files as they are now, not the commits that a push sends.
- Two sessions in one folder see each other's edits. Both may be asked, a review by either one counts for both, and a `pause` is used up by whichever finishes first.
- A review counts only on the machine where it was made. It stays valid for 90 days, also when the pack gains a rule.
- If the script fails, takes longer than 30 seconds or `python3` is missing, the agent goes on. GitHub Copilot is the exception: when a hook cannot start, for example without `python3`, it denies the call, so every shell command and edit is denied.
- On pi, a main session has pi-subagents load the gate in its subagents, and names itself to them in the environment variable `STEWARD_PACK_GATE_PI_MAIN` (tested with pi-subagents 0.91.0). A subagent that pi-subagents runs on another CLI or machine is outside this check. One that it runs in a terminal pane (`machine: "local"`) is not tested. The variable belongs to one main session per process: in a program that runs several main pi sessions at once in one process, only the first one's subagents are checked. pi-subagents takes one registration of this kind per session. When the gate cannot make it, for example because another pi package has, it says so once and that session's subagents are not checked. While the gate is registered, pi-subagents does not start a subagent whose launch denies extensions (`capabilityCeiling.denyExtensions`), or when the gate's file for subagents is gone: start pi again after you remove the plugin.
- A subagent's finish is never checked. On Claude Code, GitHub Copilot and pi its `before` commands are checked against its main session. On Copilot, a subagent started by another subagent names that subagent as its parent, so its `before` commands are not held back by the main session's open files. An edit it makes in a gated folder that the main session and its direct subagents have not touched is not checked when the main session finishes.
- The first look at a session's files reads all gated files: about 0.2 seconds for 1,800 files, and about 8 seconds for 34,000.

Fingerprints and settled versions are in `${XDG_STATE_HOME:-~/.local/state}/steward-pack-gate/`. The agent's commands write to `.steward/inbox/` in the repo, which ignores itself in git; the next hook empties it. They sign what they write with a key from the state folder, so files that a repo or a pull request brings along do not count; the gate names them when it asks. The agent needs to read that folder: a sandbox that hides it makes the commands fail with the cause. `.steward` and `.steward/inbox` must be real folders: the gate does not use an inbox behind a link.

## Development

```
python3 -m unittest discover -s plugins/steward-pack-gate/tests
node --test 'plugins/steward-pack-gate/tests/pi/*.test.mjs'
claude --plugin-dir /path/to/steward/plugins/steward-pack-gate
copilot --plugin-dir /path/to/steward/plugins/steward-pack-gate
pi -e /path/to/steward/plugins/steward-pack-gate/pi/extensions/steward-pack-gate/index.ts
```
