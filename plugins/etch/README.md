<p align="center">
  <img src="images/etch_logo.png" alt="etch" width="180" />
</p>

# etch

Etch your codebase into a printable diagram, tailored to whoever needs to see it.

![Hero: the etch penguin sketching on an easel; the same description fans out into three audience-shaped diagrams — developer, product manager, end user](images/etch_hero.png)

The same description of a single-page app's login-to-dashboard journey, etched for three audiences:

**Developer** — onboarding to this codebase

![Developer view: technical sequence with components, REST calls, JWT, and JSON payloads](images/etch_example_developer.png)

**Product manager** — presenting in a product review

![Product manager view: four-stage feature and capability map with value labels](images/etch_example_pm.png)

**End user** — opening the app for the first time

![End user view: illustrated four-step onboarding poster, jargon-free](images/etch_example_end_user.png)

Same description in. Whichever diagram each audience needs out.

## Why etch

Diagrams are scarce in your docs because drawing them is slow. Worse, the same system needs to look one way in a runbook, another in an exec deck, and a third in onboarding — so the cost compounds. etch generates whichever version you need, from one description, in 30–60 seconds.

It runs as an MCP server, so it plugs into any MCP-aware agent. Generation runs through a pluggable image provider — Google's Nano Banana 2.1 (`gemini-nano-banana-2.1`) by default for final renders, ultra-fast Nano Banana 2 Lite (`gemini-3.1-flash-lite-image`) for quick variant options, Nano Banana Pro (`gemini-3-pro-image`), or Microsoft's MAI-Image-2.7 if you prefer.

## Who it is for

- People who want a diagram and don't want to draw it.
- People who want the same system shown several different ways for several different rooms.
- Anyone whose READMEs, runbooks, slide decks, and onboarding docs feel undersupplied with diagrams.

## Quick start

etch installs from the Engen-Tech plugin marketplace. Every harness needs [uv](https://docs.astral.sh/uv/) on the PATH and `GOOGLE_API_KEY` set in the environment the harness starts from.

If you installed `etch@etch` from this repo before, uninstall it first. That catalog is retired.

**Claude Code** ([details](docs/how-to/claude-code.md)):

```bash
claude plugin marketplace add https://github.com/Engen-Tech/plugin-marketplace.git
claude plugin install etch@engen-tech --scope user
```

**Codex CLI** ([details](docs/how-to/codex.md)). The plugin brings the MCP server; no `config.toml` entry is needed:

```bash
codex plugin marketplace add Engen-Tech/plugin-marketplace
codex plugin add etch@engen-tech
```

**GitHub Copilot CLI**:

```bash
copilot plugin marketplace add Engen-Tech/plugin-marketplace
copilot plugin install etch@engen-tech
```

**pi** ([details](docs/how-to/pi.md)). `pi install git:github.com/Engen-Tech/plugin-marketplace` gives you the skill. Add the MCP server to `~/.pi/agent/mcp.json` as the pi how-to shows.

**Any other MCP client**: add etch to your MCP config (Claude Desktop's `claude_desktop_config.json`, or equivalent):

```json
{
  "mcpServers": {
    "etch": {
      "command": "uvx",
      "args": ["--from", "/path/to/etch", "etch"],
      "env": { "GOOGLE_API_KEY": "your_api_key_here" }
    }
  }
}
```

Restart your agent, then try: *"etch a diagram of three boxes connected by arrows."* You'll get back a `job_id`, then ~30–60s later a saved PNG.

For the long version (uv install, alternative install paths, troubleshooting), see [`install.md`](install.md).

## Tools

Generation is async to stay within MCP client tool-call timeouts:

- `start_diagram_job(description, aspect_ratio="16:9", resolution="2K", output_dir=None, audience=None, model="gemini-nano-banana-2.1", reference_images=None, thinking_level=None)` — kicks off generation, returns a `job_id` immediately. When `audience` is provided (free-form string up to 4000 chars), etch wraps your description with instructions to tailor abstraction, vocabulary, emphasis, and visual register to that audience. When `audience` is `None` or empty, the prompt is byte-identical to the no-audience case. The `model` param picks the image provider (defaults to `gemini-nano-banana-2.1`); see [Models](#models). `reference_images` takes a list of image file paths (typically a prior job's output PNG or a winning variant) to condition the new render on; see [Draft to final](#draft-to-final-refining-with-reference-images). `thinking_level` (`"minimal"`, `"medium"`, or `"high"`) tunes reasoning depth on Nano Banana 2.1.
- `start_variant_job(descriptions, aspect_ratio="16:9", resolution="1K", output_dir=None, audience=None, model="gemini-3.1-flash-lite-image", thinking_level=None)` — takes 1–5 descriptions, each a distinct composition of the same diagram, and generates one image per description, concurrently, under a single `job_id`. Defaults to Nano Banana 2 Lite (`gemini-3.1-flash-lite-image`) at 1K so a whole set of candidates generates quickly and cheaply; see [Variants: pick one, refine it](#variants-pick-one-refine-it). The `audience` wrap applies to each description.
- `check_job_status(job_id)` — poll every ~10s. Single-image jobs return `queued (Xs)`, `generating (Xs)`, `complete (Xs) — saved to <path>`, or `failed (Xs): <reason>`. Variant jobs return `generating (Xs elapsed, k/n complete)` while running, then `complete (Xs) — k/n variants saved` followed by one `variant <i>: <path>` line per saved image, in input order. If some variants fail, the job still completes with the ones that saved; only zero successes marks it `failed`.

`aspect_ratio` ∈ `{1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 4:5, 5:4, 21:9}` (`gemini-nano-banana-2.1` and `gemini-3.1-flash-lite-image` also accept `4:1, 1:4, 8:1, 1:8`). `resolution` ∈ `{1K, 2K, 4K}`, plus `512px` on `gemini-nano-banana-2.1` (`gemini-3.1-flash-lite-image` is `1K` only; `mai-image-2.7` supports `1K` and `2K` across 7 ratios). The PNGs are written to `output_dir`. Pass it every time: the default is the server's working directory, which is not always your folder. The bundled skill does this for you. The server and client must share a filesystem. Unsupported combos are rejected up front, not silently downscaled.

## Models

etch generates through a pluggable provider seam. Gemini is the default; MAI-Image-2.7 is an optional alternative.

| model id | provider | capabilities | env |
|-|-|-|-|
| `gemini-nano-banana-2.1` (default) | Google Nano Banana 2.1 | all 14 ratios incl. 4:1/8:1; 512px, 1K, 2K & 4K; up to 14 reference images; `minimal`/`medium`/`high` thinking | `GOOGLE_API_KEY` |
| `gemini-3.1-flash-lite-image` (variants default) | Google Nano Banana 2 Lite | all 14 ratios incl. 4:1/8:1; 1K only; up to 14 reference images | `GOOGLE_API_KEY` |
| `gemini-3-pro-image` | Google Gemini 3 Pro Image (Nano Banana Pro) | 10 standard ratios incl. 21:9; 1K, 2K & 4K; up to 14 reference images; `high` thinking | `GOOGLE_API_KEY` |
| `mai-image-2.7` | Microsoft MAI-Image-2.7 (Azure Foundry **or** OpenRouter) | 7 ratios (1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3); 1K & 2K; up to 5 reference images | `MAI_API_KEY`+`MAI_ENDPOINT`, or `OPENROUTER_API_KEY` |

Nano Banana 2 Lite handles ultra-fast 1K exploration for `start_variant_job`, while Nano Banana 2.1 handles full `2K`/`4K` final renders with configurable `thinking_level` (`high` for dense schematics) and zero panoramic tiling artifacts.

MAI setup (endpoint, deployment, the OpenRouter alternative) is covered in [`install.md`](install.md).

## Draft to final: refining with reference images

Gemini's image model has no reproducibility seed — it's autoregressive, so the same prompt and settings produce a different image every time you call it. There's no way to resubmit a prompt and get the same picture back.

To carry an approved draft's composition and style forward into a higher-resolution or refined render, pass the draft's PNG back in as a reference image instead of re-describing it:

```
start_diagram_job(description, reference_images=["path/to/approved_draft.png"], resolution="2K")
```

Gemini accepts up to 14 reference images this way — hand it one prior output, or several, and it conditions the new render on them. `mai-image-2.7` accepts up to 5 reference images (via `/mai/v1/images/edits` on Foundry or `input_references` on OpenRouter).

This is the workflow for "sketch a rough draft, approve it, then refine or up-res it" — regenerating from the prompt alone gives you a different composition, not a sharper version of the one you approved.

## Variants: pick one, refine it

Since every run is a fresh roll, you can't shop for a good composition by re-running one prompt. The cheap way to land one is to generate several deliberate candidates at low resolution, pick the best, and refine the pick:

1. **Author variants.** Your agent writes up to 5 distinct compositions of the same diagram — same content, different layout, grouping, or emphasis.
2. **Generate options quickly.** `start_variant_job(descriptions=[...])` renders one 1K image per composition on Nano Banana 2 Lite (`gemini-3.1-flash-lite-image`), concurrently, under one `job_id`. Results come back in input order, so each path maps to the composition that produced it.
3. **Pick.** The agent presents the images and recommends one; you choose.
4. **Render the final.** `start_diagram_job(description, model="gemini-nano-banana-2.1", resolution="2K", thinking_level="high", reference_images=["path/to/the_pick.png"])` upgrades the chosen composition at full `2K` or `4K` resolution on Nano Banana 2.1.

Passing the picked PNG via `reference_images` carries the chosen composition forward so you don't lose the layout when moving to the higher-capability final model.

## Audience-aware mode

The bundled skill at `skills/etch/SKILL.md` picks the audience from context — when you ask for a "diagram of the auth service for the runbook" or "an exec slide of the system", it infers the audience and shapes the prompt for you. It installs with the plugin on Claude Code, Codex, Copilot and pi ([docs/how-to/](docs/how-to/)); Codex started inside an etch checkout also finds it in the committed `.agents/skills/` mirror. Without the skill, pass `audience` to `start_diagram_job` directly.

The MCP itself is audience-agnostic; the skill carries the per-audience guidance, so different clients (or future skills) can call the MCP without buying into this audience model.

## How it works

![how etch works for you](images/etch_user_journey.png)

The short version is in [`how-it-works.md`](how-it-works.md): how the MCP server, the audience-aware skill, and the image provider (Nano Banana 2.1, Nano Banana 2 Lite, Nano Banana Pro, or MAI-Image-2.7) fit together.
