<p align="center"><img src="assets/banner.png" alt="Engen Inc. Plugin Marketplace" width="100%"></p>

# Engen Inc. Plugin Marketplace

**Software Design for the Next Generation**

This repository is the official plugin marketplace (`engen-tech`) from [Engen Inc.](https://engen.tech). It distributes ten plugins for Claude Code, GitHub Copilot, Codex, and pi that cover worktree delivery, subagent delegation, multi-session orchestration, coding rules for agents, documentation upkeep, plain-language writing, and architecture diagrams.

Add the marketplace once in your coding tool, then install only the plugins your team needs. Using these plugins requires a paid license agreement with Engen Inc. (see [Licensing](#licensing)).

## Plugin catalog

| Plugin | What it does | Supported tools | License |
|-|-|-|-|
| [`hatch`](plugins/hatch/README.md) | Turns a task into a plan of work items, builds each item in an isolated git worktree, verifies each item against its acceptance check, and merges approved work onto an integration branch for human review. Never pushes or opens pull requests. | Claude Code, GitHub Copilot, Codex, pi | Proprietary |
| [`steward-delegation`](plugins/steward-delegation/README.md) | Routes tasks to seven pinned subagent profiles by complexity and denies consecutive direct edits on the main thread until a subagent runs (edit gate applies on Claude Code, Copilot, and pi). | Claude Code, GitHub Copilot, Codex, pi | Proprietary |
| [`steward-orchestration`](plugins/steward-orchestration/README.md) | Coordinates primary and secondary roles across multiple Claude Code sessions working on one initiative, backed by a shared registry. | Claude Code | Proprietary |
| [`steward-prose-gate`](plugins/steward-prose-gate/README.md) | Blocks agent replies and `gh pr create`/`gh pr edit` pull request bodies that read like AI-generated text or contain banned phrases, and asks for a plain-language revision. | Claude Code, GitHub Copilot, Codex, pi | Proprietary |
| [`development-dojo`](plugins/development-dojo/README.md) | Stack packs: short rule sets with a review checklist that agents load while they write or review code. Covers writing less code, Python, FastAPI, Go naming, Go with htmx, Vue, and Angular. | Claude Code, GitHub Copilot, Codex, pi | Proprietary |
| [`steward-pack-gate`](plugins/steward-pack-gate/README.md) | Asks the agent to review changed files against the stack packs your repository names, before it finishes or runs a command such as a push. A repository switches it on with one file. | Claude Code, GitHub Copilot, Codex, pi | Proprietary |
| [`steward-doc-gardner`](plugins/steward-doc-gardner/README.md) | Corrects documentation that no longer matches the code. A script writes the edits and refuses to change dated notes, plans, decisions, and changelogs. | Claude Code, GitHub Copilot, Codex, pi | Proprietary |
| [`steward-kaizen`](plugins/steward-kaizen/README.md) | Improves stack packs from overrides that keep coming back: adds missing rules to a repository's own packs and proposes every other change. Never loosens or removes a rule. | Claude Code, GitHub Copilot, Codex, pi | Proprietary |
| [`plainlanguage`](plugins/plainlanguage/skills/plainlanguage/SKILL.md) | Plain-language writing and editing skill for prose readers must act on, plus the ASD-STE100 controlled register for procedures and runbooks. | Claude Code, GitHub Copilot, Codex, pi | Proprietary |
| [`etch`](plugins/etch/README.md) | Generates audience-aware architecture and codebase diagrams (PNG) through an async MCP server and skill, using Google Gemini image models or Microsoft MAI-Image-2.7. | Claude Code, GitHub Copilot, Codex, pi | Proprietary |

## Recommended plugin sets

Install only the plugins that match your workflow.

| If you want | Install |
|-|-|
| Plain-language writing and prose checks | `plainlanguage`, `steward-prose-gate` |
| Subagent delegation | `plainlanguage`, `steward-delegation` (add `steward-prose-gate` to enforce plain prose on replies and pull requests) |
| Multi-session orchestration (Claude Code) | `plainlanguage`, `steward-delegation`, `steward-prose-gate`, `steward-orchestration` |
| Coding rules for agents | `development-dojo`, `steward-delegation` (add `steward-pack-gate` to make the review certain) |
| Stack packs that learn from repeated overrides | `steward-kaizen`, with `development-dojo` or your repository's own packs |
| Documentation that keeps up with the code | `steward-doc-gardner` |
| Parallel worktree delivery | `hatch` |
| Architecture and codebase diagrams | `etch` |

### Companion plugins

No plugin declares automatic package dependencies, so install companion plugins yourself:

- `steward-delegation` and `steward-prose-gate` refer to `plainlanguage`, but both work without it.
- `steward-orchestration` relies on `steward-delegation` and notifies you once if it is missing.
- The `steward-delegation` writer agent preloads `plainlanguage`. On Claude Code, the agent receives the full skill text. On pi (`pi-subagents` 0.31.0 and later), it receives the skill name, description, and path, and reads the file itself.

## How to install

Follow the instructions for your coding tool.

### Claude Code

Run these commands for each `CLAUDE_CONFIG_DIR` profile. Install only the plugins you need.

```bash
claude plugin marketplace add https://github.com/Engen-Tech/plugin-marketplace.git
claude plugin install hatch@engen-tech --scope user
claude plugin install plainlanguage@engen-tech --scope user
claude plugin install steward-prose-gate@engen-tech --scope user
claude plugin install steward-delegation@engen-tech --scope user
claude plugin install steward-orchestration@engen-tech --scope user
claude plugin install etch@engen-tech --scope user
claude plugin install development-dojo@engen-tech --scope user
claude plugin install steward-pack-gate@engen-tech --scope user
claude plugin install steward-doc-gardner@engen-tech --scope user
claude plugin install steward-kaizen@engen-tech --scope user
```

- **Use the HTTPS URL.** An SSH clone breaks `claude plugin update`.
- **Prerequisites for `hatch`:** git 2.23 or newer, [uv](https://docs.astral.sh/uv/), and Python 3.11 or newer (`python3` on `PATH`).
- **Prerequisites for `steward-doc-gardner` and `steward-kaizen`:** Python 3.9 or newer (`python3` on `PATH`).
- **Prerequisites for `etch`:** `uv` on `PATH` and `GOOGLE_API_KEY` set in your environment (or MAI/OpenRouter credentials; see [plugins/etch/install.md](plugins/etch/install.md)).

### GitHub Copilot

Close all running Copilot sessions before installing.

```bash
copilot plugin marketplace add Engen-Tech/plugin-marketplace
copilot plugin install hatch@engen-tech
copilot plugin install plainlanguage@engen-tech
copilot plugin install steward-prose-gate@engen-tech
copilot plugin install steward-delegation@engen-tech
copilot plugin install etch@engen-tech
copilot plugin install development-dojo@engen-tech
copilot plugin install steward-doc-gardner@engen-tech
copilot plugin install steward-kaizen@engen-tech
copilot plugin install steward-pack-gate@engen-tech
```

- **Do not install unsupported plugins.** Copilot reads the same `.claude-plugin/marketplace.json` catalog as Claude Code, so it also lists `steward-orchestration`, which does not run on Copilot.
- **Prerequisite for `steward-pack-gate`:** `python3` on `PATH`. Without it, Copilot denies every shell command and edit while the plugin is installed.
- **Prerequisites for `hatch`:** git 2.23 or newer, `uv`, and Python 3.11 or newer (`python3` on `PATH`).
- **Prerequisites for `steward-doc-gardner` and `steward-kaizen`:** Python 3.9 or newer (`python3` on `PATH`).
- **Prerequisites for `etch`:** `uv` on `PATH` and `GOOGLE_API_KEY` set in your environment (or MAI/OpenRouter credentials; see [plugins/etch/install.md](plugins/etch/install.md)).

### Codex

```bash
codex plugin marketplace add Engen-Tech/plugin-marketplace
codex plugin add hatch@engen-tech
codex plugin add plainlanguage@engen-tech
codex plugin add steward-prose-gate@engen-tech
codex plugin add steward-delegation@engen-tech
codex plugin add etch@engen-tech
codex plugin add development-dojo@engen-tech
codex plugin add steward-pack-gate@engen-tech
codex plugin add steward-doc-gardner@engen-tech
codex plugin add steward-kaizen@engen-tech
```

- **Trust plugin hooks after installing or updating.** Open `/hooks` once and approve each plugin's hooks. `codex exec` silently skips hooks from untrusted plugins.
- **`steward-kaizen` and protected folders:** Codex's `workspace-write` sandbox keeps `.agents` read-only, so kaizen asks for approval before it adds a rule to a pack there. Where nobody can approve, as in a plain `codex exec`, it reports the rule as a proposal and changes nothing.
- **Prerequisites for `steward-doc-gardner` and `steward-kaizen`:** Python 3.9 or newer (`python3` on `PATH`).
- **Prerequisites for `hatch`:** git 2.23 or newer, `uv`, and Python 3.11 or newer (`python3` on `PATH`).
- **Prerequisites for `etch`:** `uv` on `PATH` and `GOOGLE_API_KEY` set in the environment you start Codex from (or MAI/OpenRouter credentials). The plugin bundles both the skill and the MCP server; see [plugins/etch/docs/how-to/codex.md](plugins/etch/docs/how-to/codex.md).

### pi

```bash
pi install npm:pi-subagents
pi install git:github.com/Engen-Tech/plugin-marketplace
```

`pi install` installs the full pi package (`development-dojo`, `etch` skill, `hatch`, `plainlanguage`, `steward-delegation`, `steward-doc-gardner`, `steward-kaizen`, `steward-pack-gate`, and `steward-prose-gate`).

- **Additional step for `etch`:** pi packages cannot register MCP servers automatically. Add the `etch` server entry to `~/.pi/agent/mcp.json` by following [plugins/etch/docs/how-to/pi.md](plugins/etch/docs/how-to/pi.md).
- **Prerequisites for `hatch`:** git 2.23 or newer, `uv`, Python 3.11 or newer, and Node `>=22.19.0`. Its tools and skills activate only in projects you have trusted.
- **Remove manual `plainlanguage` copies.** pi keeps the first skill it finds with a given name and reads `~/.agents/skills` before packages. A manual `plainlanguage` copy in `~/.agents/skills` hides the marketplace plugin without warning. Delete the old copy to use the plugin.
- **Load only part of the package.** Replace the package entry in your pi settings with one of these filters:

  Prose gate only:

  ```json
  {"source": "git:github.com/Engen-Tech/plugin-marketplace", "extensions": ["plugins/steward-prose-gate/pi/extensions/steward-prose-gate/index.ts"], "skills": []}
  ```

  All extensions with `steward-delegation` skills only, excluding `plainlanguage` and `etch` (keep the trailing `/**`):

  ```json
  {"source": "git:github.com/Engen-Tech/plugin-marketplace", "skills": ["plugins/steward-delegation/pi/skills/**"]}
  ```

## Upgrading from earlier releases

- **From `steward` 0.14.2:** Follow the per-tool migration steps in the [steward README](https://github.com/TejGandham/steward#readme).
- **From standalone `etch`:** Uninstall `etch@etch` or `etch@etch-local` (and remove any manual `[mcp_servers.etch]` entry from `~/.codex/config.toml`) before installing `etch@engen-tech`. Leaving both installed loads duplicate components that conflict.

## Licensing

All plugins in this marketplace are proprietary software owned by Engen Inc. This repository is published for viewing only and grants no license to use, copy, modify, or distribute the software. See [LICENSE](LICENSE).

A paid license agreement with Engen Inc. overrides [LICENSE](LICENSE) and governs your use. To request a license, contact Engen Inc. at `inquiries [at] engen [dot] tech` or visit [engen.tech](https://engen.tech).


## Release process

Engen Inc. publishes each plugin automatically from its product repository as a `release: <plugin> <version>` commit. Claude Code and GitHub Copilot read `.claude-plugin/marketplace.json`, Codex reads `.agents/plugins/marketplace.json`, and pi installs the repository through `package.json`.

Do not edit `plugins/`, the marketplace catalogs, `package.json`, or `plugins.lock.json` by hand. Every release validates the entire tree and fails if manual edits exist. See [docs/design.md](docs/design.md) for pipeline details.
