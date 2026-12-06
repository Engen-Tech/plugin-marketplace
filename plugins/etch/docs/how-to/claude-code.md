# Use etch with Claude Code

etch is a Claude Code plugin in the Engen-Tech plugin marketplace: one skill plus the etch MCP server. Installing the plugin is the whole setup. The MCP server is in the plugin manifest and registers by itself.

## Install

If you installed `etch@etch` from the etch repo before, remove it first. That catalog is retired:

```bash
claude plugin uninstall etch@etch
```

Then install from the marketplace:

```bash
claude plugin marketplace add https://github.com/Engen-Tech/plugin-marketplace.git
claude plugin install etch@engen-tech --scope user
```

This registers:

- **The etch MCP server**, launched with `uvx` from the installed plugin's own code (`${CLAUDE_PLUGIN_ROOT}`), so the server version always matches the plugin version. Tools: `start_diagram_job`, `start_variant_job`, `check_job_status`.
- **The `etch` skill** for audience-aware diagrams. It activates when you ask for a technical or architecture diagram for a specific audience ("diagram for the architects", "exec slide of our system"), or when you name etch.

## Requirements

- [`uv`](https://docs.astral.sh/uv/) on your PATH (`uv` ships `uvx`; the MCP server builds itself on first launch and is cached after that).
- `GOOGLE_API_KEY` exported in your environment. Get one at https://aistudio.google.com/. The plugin manifest can't carry your secret; the server inherits Claude Code's environment.
- *(optional)* MAI-Image-2.7 needs its own env vars. See [`install.md`](../../install.md#using-mai-image-27-optional).

## Verify

Start a new session, then ask: *"etch a diagram of three boxes connected by arrows."* You should get a `job_id` back, and 30–60 seconds later a saved PNG path in your current folder. `claude mcp list` shows one `etch` server.

## Notes

- **Reloading.** Claude Code loads plugins at session start. After installing or updating, start a new session.
- **Updating.** `claude plugin marketplace update engen-tech`, then `claude plugin update etch@engen-tech`.
- **Manual MCP config instead.** If you only want the tools and not the skill, the MCP-config route in [`install.md`](../../install.md) still works. Non-plugin MCP clients (Claude Desktop, etc.) use it too.
