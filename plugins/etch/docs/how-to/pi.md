# Use etch with pi

pi installs the etch skill from the Engen-Tech plugin marketplace. pi packages cannot start MCP servers, so you add the etch server to `~/.pi/agent/mcp.json` yourself.

## 1. Install the skill

```bash
pi install git:github.com/Engen-Tech/plugin-marketplace
```

This clones the marketplace to `~/.pi/agent/git/github.com/Engen-Tech/plugin-marketplace` and loads the `etch` skill from `plugins/etch/skills`.

## 2. Add the MCP server

Add this entry under `mcpServers` in `~/.pi/agent/mcp.json`:

```json
{
  "mcpServers": {
    "etch": {
      "command": "uvx",
      "args": ["--from", "~/.pi/agent/git/github.com/Engen-Tech/plugin-marketplace/plugins/etch", "etch"],
      "env": { "GOOGLE_API_KEY": "${GOOGLE_API_KEY}" }
    }
  }
}
```

The server runs from the plugin folder in pi's clone, so `pi update` also updates the server. Add the MAI variables to `env` the same way if you use MAI (see [`install.md`](../../install.md#using-mai-image-27-optional)).

Check it:

```bash
pi mcp list
```

`etch` should show as connected with three tools: `start_diagram_job`, `start_variant_job` and `check_job_status`.

## Requirements

- [`uv`](https://docs.astral.sh/uv/) on your PATH. The server starts with `uvx` and builds itself on first launch.
- `GOOGLE_API_KEY` set in the environment you start pi from.

## Verify

Start pi and ask: *"etch a diagram of three boxes connected by arrows."* You get a `job_id`, then 30–60 seconds later a saved PNG path in your current folder.
