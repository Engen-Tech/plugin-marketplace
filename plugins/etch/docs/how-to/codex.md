# Use etch with Codex CLI

etch is a Codex plugin in the Engen-Tech plugin marketplace. The plugin brings both the skill and the etch MCP server. You do not add anything to `config.toml`.

## Install

If you installed `etch@etch-local` from the etch repo before, remove it, and delete any `[mcp_servers.etch]` table you added to `~/.codex/config.toml`. Otherwise Codex starts two etch servers.

```bash
codex plugin marketplace add Engen-Tech/plugin-marketplace
codex plugin add etch@engen-tech
```

Start a new Codex session after installing.

## Requirements

- [`uv`](https://docs.astral.sh/uv/) on your PATH. The server starts with `uvx` and builds itself on first launch.
- `GOOGLE_API_KEY` set in the environment you start Codex from. The plugin passes it, and the MAI variables (`MAI_TRANSPORT`, `MAI_API_KEY`, `MAI_ENDPOINT`, `MAI_DEPLOYMENT`, `OPENROUTER_API_KEY`, `OPENROUTER_URL`, `MAI_OPENROUTER_MODEL`), through to the server. Codex passes only a small default set (such as `PATH`) plus these names, so other variables do not reach the server. MAI setup is in [`install.md`](../../install.md#using-mai-image-27-optional).

## Where the images go

The skill tells Codex to pass your current folder as `output_dir`, so the PNGs land with you. If you call the tools without the skill, pass `output_dir` yourself.

## How the server runs

The plugin starts the server with `uvx --from git+https://github.com/TejGandham/etch@<commit> etch`, where `<commit>` is the commit of the release that matches the plugin version. The first start downloads and builds that commit; `uv` caches it after that.

## Use it

Name the skill with `$etch`, or describe the task ("diagram of the auth service for the runbook") and let Codex match the skill.

## Verify

Ask: *"etch a diagram of three boxes connected by arrows."* You get a `job_id`, then 30–60 seconds later a saved PNG path.

## Working inside an etch checkout

Codex started inside an etch checkout also finds the skill in the committed `.agents/skills/` mirror. If the plugin is installed too, the skill can show twice in `/skills`. That does no harm; pick either entry.

## For contributors

`.agents/skills/` is generated from `skills/`. Do not edit it by hand. After editing the skill or a manifest, run:

```bash
uv run scripts/sync_codex_skills.py              # regenerate the mirror
uv run scripts/validate_plugin.py --self-test    # manifests, version lockstep, Codex MCP file, mirror
```

The validator checks that `pyproject.toml`, `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json` carry the same version, and that `.codex-mcp.json` passes every environment variable `etch.py` reads.
