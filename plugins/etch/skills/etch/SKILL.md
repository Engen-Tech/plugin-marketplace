---
name: etch
description: 'Use ONLY when the user asks for a technical/codebase/architecture diagram aimed at a specific audience (e.g., "diagram for the architects", "exec slide of our system", "runbook diagram of the auth service"), or when they explicitly invoke etch by name ("use etch", "etch a diagram"). Both halves are required for implicit activation: a technical/system diagram AND an audience cue. Do NOT activate for generic drawing requests without an audience signal, whiteboard sketches, illustration tasks, org charts, non-codebase flowcharts, or any drawing task that is not specifically a system/codebase/architecture diagram.'
---

# etch — audience-aware diagrams

Generate codebase and architecture diagrams that are tailored to a specific reader: an architect, a developer onboarding, a product manager, an end user, an executive, or an SRE. The skill picks the audience (by inference from context, or by a single quick interview when context is too thin), picks the house-style register and canvas from context, and calls the etch MCP server with a rich audience-guidance string the model uses to steer abstraction, vocabulary, layout precision, and visual register.

## When to use this skill

Activate when:

1. The user explicitly invokes etch by name.
2. The user asks for a technical or system diagram **and** there is an audience cue in the request — explicit ("for the architects", "exec slide") or strongly implied ("for the runbook" → ops/SRE; "for the README" → developer; "board deck" → executive).

Do NOT activate when:

- The user asks for a generic "diagram" with no audience signal — that's a job for plain `start_diagram_job`, not this skill.
- The user wants a whiteboard sketch, freeform illustration, org chart, or flowchart of a non-system process.
- The user is brainstorming what to put in a diagram (that's brainstorming, not generation). If they need help composing the description itself, exit this skill and use the brainstorming skill or have them write the description by hand.

## Flow

The skill makes one inference attempt and at most one interview, then commits. It does not re-ask. If the diagram comes back wrong, the user redirects on the next turn and the skill regenerates with the correction (using `reference_images` so the layout carries forward).

1. **Confirm a description exists.** If the user has not provided enough text for the model to draw from (e.g., "draw the auth system" with no further detail), ask the user to supply a fuller description in their own words. Do not drive a brainstorming workflow over what the diagram should contain — refuse to proceed until you have a description to forward.

2. **Infer audience from context.** Read these signals:
   - Explicit audience mention in the user's message ("for execs", "for the runbook").
   - Output destination if mentioned ("for the README", "for the deck Friday", "to pin in the war room").
   - Recent files and conversation context.
   - Vocabulary and abstraction level in the description itself: class names + method names + interface boundaries → developer; capabilities + journeys → product manager; runtime + topology + datastores → ops/SRE; and so on.

3. **Infer canvas (`aspect_ratio` and `resolution`) from the same signals** (see Canvas inference table below).

4. **Pick the house-style register** (see "Which register to use" below). If the signals favor one register cleanly, announce it. Otherwise present the quick choice to the user in one short line:

   ```
   Style: storybook (default — warm clean-line editorial ink), technical editorial (crisp flat vector), dark schematic (dark-slate blueprint), or enterprise stark (navy + brass)?
   ```

   Default to **storybook** if the user does not answer or when warm editorial clarity fits.

5. **Branch on inference confidence:**
   - **Confident** (at least one direct signal present): announce the inferred audience, register, and canvas, then fire the call. Example: `Reading this as developer for a README, storybook clean-line register — 16:9, 2K. Generating now…`
   - **Not confident** (request is generic, "draw a diagram of the system" with no other signals): run the interview (see below) plus the register pick from step 4, then announce + proceed once the user picks.

6. **Build the audience guidance string.**
   - Prepend the chosen register's house-style block verbatim (storybook, technical editorial, dark schematic, or enterprise stark — see "House style" section).
   - Then embed the audience anchor's prose block verbatim as the rest of the `audience` parameter.
   - For "Other (describe)" or off-list audiences, write a short (3–5 sentence) guidance block on the fly using the same shape: who the reader is, what to emphasize, what to suppress, what visual register fits.

7. **Call `start_diagram_job`** with the description, the audience prose (register + anchor), and the inferred canvas (plus `thinking_level="high"` on the default `gemini-nano-banana-2.1` for dense diagrams). Poll `check_job_status` every ~10 seconds until the job is `complete` or `failed`. Report the final path (or the failure reason) to the user.

## Inference confidence — what counts as confident

Confidence is **high** when at least one of these holds:
- An audience word is explicit in the user's request.
- An output destination maps cleanly to one anchor (README → developer; runbook → ops; board deck → executive; product spec → PM; user help → end user; architecture review → architect).
- The description's vocabulary clusters strongly around one anchor (e.g., method/class/API names → developer; revenue/customers → executive).

Confidence is **low** when none of the above are present and the request is generic. In that case, interview.

User-provided `aspect_ratio` or `resolution` always wins over inference. Never override an explicit choice.

## House style — pick one per image

Four house-style registers are supported. Exactly one is prepended verbatim to every `audience` parameter (alongside the per-audience anchor). **The default is storybook** unless signals or the user pick another register.

### Storybook (default — warm *ligne claire* editorial ink)

The flagship etch register. Inspired by Franco-Belgian *ligne claire* clean-line illustration, David Macaulay's *The Way Things Work*, and artisanal editorial infographics: warm, approachable, and richly detailed without wet watercolor blur or messy pigment bleed. Ideal for READMEs, developer explainers, onboarding docs, product maps, user journeys, and hero/blog artwork. The full prose, sent verbatim:

```
House style — applies to every etch image regardless of audience:

Visual register: warm ligne claire editorial ink illustration — inspired by Franco-Belgian clean-line illustration, David Macaulay's "The Way Things Work", and high-craft publication explainers. Warm and approachable while maintaining razor-sharp technical precision.

- Background: clean, smooth warm cream / light parchment (~#FAF6EE). Never sterile pure #FFFFFF; keep the surface smooth and clean with no heavy blotchy paper grain that muddies small text.
- Linework: crisp, confident technical-pen ink outlines in deep warm charcoal (~#262320, never harsh #000). Deliberate ink-weight hierarchy: medium strokes (~2px) for primary containers, nodes, and focal objects; fine crisp strokes (~1px) for internal details, connectors, and leader lines. Clean geometric control with slight editorial warmth — no sketchy wobble or messy cross-hatching.
- Color application: opaque matte flat-color fills with clean two-tone cel/gouache shading strictly contained inside crisp ink outlines (screenprint / modern editorial book finish). Zero translucent wet washes, zero blotchy pigment puddles, and zero color bleeding or haloing outside borders.
- Palette (warm, intentional, and functional — assign colors consistently by semantic role or stage): marigold ochre (#E8B959), botanical sage green (#8FB89B), calm cerulean blue (#7DA5C4), warm terracotta (#DF866B), warm stone (#E8DFD1), and deep espresso-charcoal ink (#262320).
- Rich micro-detail: draw crisp, meaningful illustrated details inside cards and nodes (clean miniature UI panels, tidy server/database icons, numbered stage badges, clear queue tracks, payload callouts) — never vague cloudy blobs or unreadable squiggle-lines pretending to be text.
- Typography: warm, crisp geometric/humanist sans-serif for headings and labels (high editorial print legibility — never messy hand-lettering); clean monospaced type for code identifiers, endpoints, JSON snippets, ports, and filenames. Render every label accurately spelled and cleanly separated from arrows.
- Layout & framing: clear visual reading path (left-to-right flow, layered tiers, or numbered panels) with neatly routed ink arrows, crisp arrowheads, and generous negative space. NO outer frame, border, or drop shadow around the image — the canvas IS the artifact.
```

### Technical editorial (alternate — crisp flat vector)

Use when the user wants a pure 2D flat-vector schematic in the vein of Stripe engineering docs, ByteByteGo, or modern cloud architecture handbooks. The full prose, sent verbatim:

```
House style — applies to every etch image regardless of audience:

Visual register: precision 2D flat-vector technical schematic — Stripe engineering docs and ByteByteGo reference clarity. Crisp geometric control, zero painterly texture, zero hand-drawn wobble.

- Background: clean cool off-white canvas (~#F8FAFC) with generous negative space.
- Shapes & strokes: sharp geometric cards and nested subsystem boundaries with subtle 6px corners, uniform crisp ~1.5px neutral borders (#CBD5E1 for outer zones, #334155 for primary nodes), and subtle tinted header bars.
- Connectors: strictly 90-degree orthogonal elbow lines with clean arrowheads and clear spacing so lines never collide with labels.
- Semantic palette (clean flat fills and 8–12% surface tints): cobalt blue (#2563EB) for compute/services, teal (#0D9488) for ingress/edge, warm amber (#D97706) for async queues/events, emerald (#059669) for storage/databases, slate ink (#0F172A) for primary text.
- Typography: crisp geometric sans-serif headings with strong size hierarchy; true monospaced typography for code identifiers, API routes, ports, schemas, and file paths. Every label accurately spelled.
- Framing: NO outer frame, border, or drop shadow around the whole image. Content extends cleanly across the canvas.
```

### Dark schematic (alternate — high-contrast dark blueprint)

Use for dark-mode READMEs, SRE incident wallboards, dark presentation decks, or when the user asks for a dark-mode/blueprint schematic. The full prose, sent verbatim:

```
House style — applies to every etch image regardless of audience:

Visual register: high-contrast dark-slate vector engineering blueprint. Crisp luminous geometry on a deep dark canvas, zero gradients that muddy text, zero painterly texture.

- Background & surfaces: deep midnight slate canvas (~#0F172A), elevated module cards (~#1E293B) with crisp ~1.5px slate borders (#334155), and subtle dashed zone containers for clusters or trust boundaries.
- Connectors: crisp orthogonal vector data-bus lines with sharp arrowheads, color-coded by role: bright cyan (#38BDF8) for ingress/auth, electric blue (#60A5FA) for synchronous service calls, warm amber (#FBBF24) for async events/queues, and mint green (#34D399) for persistence/caching.
- Typography: high-contrast off-white (#F8FAFC) geometric sans-serif for titles and component names; muted cool gray (#94A3B8) for annotations; crisp monospaced font for endpoints, protocols, ports, and code symbols. Zero gibberish text.
- Framing: NO outer frame or drop shadow around the canvas. Balanced negative space and unobstructed label placement.
```

### Enterprise stark (alternate — navy & brass publication)

Use when the reader expects a serious authored publication look: enterprise architecture reviews, board decks, security review artifacts, or B2B platform documentation. The full prose, sent verbatim:

```
House style — applies to every etch image regardless of audience:

Visual register: authored editorial technical illustration — Increment Magazine, Stripe Press books, "Designing Data-Intensive Applications", Distill.pub. Confident, structured, and crisp.

- Background: warm off-white / pale cream (~#F4EFE6), smooth matte finish with zero paper grain or mottling.
- Linework & geometry: deep ink near-black (#0E1726), crisp uniform strokes, precise rectangles with subtle 4–6px rounded corners, and opaque flat matte fills strictly bounded inside crisp borders.
- Palette (navy-dominant with one focal brass accent): deepest navy (#0F2347), mid navy (#243E66), and dusty indigo (#4F6691) for lane/section header blocks with cream labels; pale cream module interiors with ink-navy text; antique brass (#B68B3E) as the single warm accent on critical boundaries, identifier highlights, and focal arrow markers.
- One expressive design moment: the central focal element (external system boundary, AI core, or primary gateway) receives a clean stippled/halftone brass fill and brass border so the eye lands there immediately.
- Typography: characterful modern sans-serif for headings and labels; monospaced for code identifiers, file paths, endpoints, and model names. Strong size hierarchy and generous negative space.
- Framing: NO outer frame, border, or drop shadow around the canvas. Content extends cleanly to the edges.
```

### Which register to use

- **Storybook (default)** when: general technical explainers, READMEs, blog posts, onboarding docs, project brand assets, marketing/hero visuals, the End user anchor, or when the user asks for something "warm", "friendly", "illustrated", or gives no conflicting register cue.
- **Technical editorial** when: the user asks for "flat vector", "ByteByteGo", "Stripe style", "clean vector", or a dense multi-service API/cloud schematic for engineering docs.
- **Dark schematic** when: the user asks for "dark mode", "dark theme", "blueprint", or a dark-background SRE/slide schematic.
- **Enterprise stark** when: the user asks for "enterprise", "stark", "boardroom", "B2B", or "serious publication", or the destination is a board deck, executive review, or security review.
- **Otherwise** (genuinely ambiguous): present the 4-way choice from Flow step 4.

The per-audience anchor still layers on top of whichever register is chosen. Where an anchor specifies a visual emphasis that complements the chosen register, combine them; where an anchor conflicts with a color rule (for example, End user warm tones vs. navy-dominance), the audience anchor wins on that conflict while the rest of the house style still holds.

## The six audience anchors

When the inferred or selected audience matches one of these six, embed the chosen register's house-style block verbatim followed by the corresponding anchor prose **verbatim** as the `audience` parameter. Do not paraphrase.

### Architect

```
Reader is a software architect or staff/principal engineer evaluating system structure and integration. Show component boundaries, layered architecture (presentation/application/domain/data), deployment topology (services, regions, network zones), and integration seams between subsystems. Suppress code-level detail like class lists, method signatures, or inner module structure. Use precise architectural terms (bounded context, anti-corruption layer, circuit breaker, blast radius). Enforce clear orthogonal or neatly routed connectors, explicit trust/network boundary boxes, and sharp non-overlapping technical labels so scaling, failure isolation, and team ownership boundaries are clear at a glance.
```

### Developer

```
Reader is a software developer onboarding to or working in this codebase. Show modules and packages, data flow between them, key API surfaces, important types and classes, and sequence flows for common operations. Include concrete source-tree detail (exact file names, module paths, function names, HTTP routes, and realistic compact JSON/type snippets where helpful). Suppress business framing, exec-level abstraction, and roadmap fluff. Use crisp monospaced typography for all code identifiers, cleanly routed labeled arrows, and legible miniature UI/data panels with real text (never squiggly placeholder lines) so the reader can map every box to the codebase within minutes.
```

### Product manager

```
Reader is a product manager or technical PM evaluating features, prioritization, and user-facing surface area. Show the feature and capability map, primary user journeys, clear numbered stages, value labels per area, and integration points only at the level needed to reason about scope and dependencies. Suppress code references, infrastructure detail, and protocol-level concerns. Use plainspoken language with the product's own feature names; avoid implementation jargon (replace "Postgres write replica lag" with "database sync"). Enforce clean sectioning, generous whitespace, and a clear left-to-right stage progression suitable for product reviews.
```

### End user

```
Reader is an end user of the product — non-technical, interested in what the system does for them, not how it is built. Show a what-it-does view: the user's step-by-step journey, plain-language descriptions of each step, and friendly clear icons suggesting action (send, save, share, search). Suppress anything labeled "system", "service", "module", "API", architectural decomposition, and any internal jargon. Use everyday conversational vocabulary, warm approachable tones, tidy illustrated scenes, and crisp readable callouts so the reader feels oriented and confident.
```

### Executive

```
Reader is a C-level executive, board member, or senior non-technical stakeholder making business decisions in 30 seconds. Show one big-picture view of the system at the level of business outcomes and major capability clusters; show how parts relate to revenue, customers, or strategic goals. Suppress all low-level components, code labels, and anything requiring zoom or close reading. Use business vocabulary and bold, minimalist visual hierarchy with large readable headings, minimal nodes, and a single unmistakable eye path suitable for a board-deck slide.
```

### Ops / SRE

```
Reader is an SRE, on-call engineer, or operations lead responsible for runtime health. Show runtime topology (services, datastores, queues, caches, load balancers), failure modes and blast radius, observability hooks (logs, metrics, traces), escalation paths, and protocol/port annotations on key edges. Suppress build-time concerns and source file layout. Use precise operational terminology (p99 latency, leader election, DLQ depth, saturation). Enforce crisp monospace labels, clear service-tier color coding (critical-path vs. supporting) with a concise legend, and high print/wall-pinning legibility for use during an incident.
```

## Canvas inference

| Signal in context | aspect_ratio | resolution |
|-|-|-|
| README, blog post, slide deck, "presentation" | 16:9 | 2K |
| Dense multi-service architecture, "4K", "ultra detailed", wall poster / print | 16:9 or 3:4 | 4K |
| Editorial print / book diagram | 3:2 (landscape) or 2:3 (portrait) | 2K |
| Poster, print, "pin it up", "wall" | 3:4 | 2K (or 4K if dense) |
| Banner, header, "wide", "panoramic" | 21:9 (or 4:1 / 8:1 on NB2.1) | 2K |
| Mobile, social card, "share" | 9:16, 4:5, or 1:1 | 2K |
| "Quick draft", "rough", explicit speed signal | (keep above ratio) | 1K |
| Nothing detectable | 16:9 | 2K |

User-provided `aspect_ratio` / `resolution` always win over inference. Never override an explicit choice.

## Interview format (only when audience inference fails)

Send a single message, multiple choice. Never multi-step:

```
Who's this diagram for? Quick pick:
  A. Architect — boundaries, layers, deployment
  B. Developer — modules, data flow, APIs
  C. Product manager — features, journeys, value
  D. End user — what-it-does, plain language
  E. Executive / stakeholder — big picture, business outcomes
  F. Ops / SRE — runtime, failure modes, runbook-friendly
  G. Other (describe)
```

A–F map to the six anchor prose blocks above. G triggers the on-the-fly path: write a 3–5 sentence guidance block matching the structure (who the reader is → what to emphasize → what to suppress → visual register), then proceed.

## Calling the MCP

The etch MCP exposes three tools:

- `start_diagram_job(description, aspect_ratio="16:9", resolution="2K", output_dir=None, audience=None, model="gemini-nano-banana-2.1", reference_images=None, thinking_level=None)` — returns a `job_id` immediately.
- `start_variant_job(descriptions, aspect_ratio="16:9", resolution="1K", output_dir=None, audience=None, model="gemini-3.1-flash-lite-image", thinking_level=None)` — one image per description (1–5 allowed), generated concurrently under a single `job_id`. Defaults to the ultra-fast Flash-Lite model at `1K` for quick option exploration; the `audience` wrap applies to each description.
- `check_job_status(job_id)` — poll every ~10s. Single-image jobs return `queued (Xs)`, `generating (Xs)`, `complete (Xs) — saved to <path>`, or `failed (Xs): <reason>`. Variant jobs return `generating (Xs elapsed, k/n complete)`, then `complete (Xs) — k/n variants saved` plus one `variant <i>: <path>` line per saved image, in input order.

Pass the full audience prose block (chosen house-style register verbatim + anchor verbatim, or your on-the-fly block) as the `audience` argument. Keep the user's core content intact in `description` — when enriching layout clarity, follow the prompt-crafting checklist below without dropping any user-supplied component or label. Pass the inferred (or user-specified) `aspect_ratio`, `resolution`, and `thinking_level`.

Always pass `output_dir` to `start_diagram_job` and `start_variant_job`: the absolute path of the user's current working directory, unless the user names another folder. Do not rely on the default. The server's own working directory is not always the user's folder, so without `output_dir` the PNGs can land somewhere the user does not expect.

### Prompt-crafting tips for crisp, detailed diagrams

- **Quote exact required labels:** Enclose literal component names, titles, routes, and badges in `"double quotes"` inside the description when precision matters — Nano Banana models render quoted strings with high spelling accuracy.
- **Declare spatial layout & reading path:** Name the composition explicitly (`left-to-right 4-stage flow`, `3 horizontal tiers`, `hub-and-spoke around API Gateway`, `isometric cutaway`) so connectors don't tangle.
- **No placeholder squiggles:** If a box shows a miniature UI screen or JSON payload, name real short labels or realistic compact fields so the model renders crisp legible text instead of wavy placeholder bars.
- **Use `4K` + `thinking_level="high"` for dense schematics:** When a diagram has >8 nodes, nested containers, or small monospace route/port annotations, `resolution="4K"` and `thinking_level="high"` (on `gemini-nano-banana-2.1`; always active on `gemini-3-pro-image`) noticeably sharpen text and connector routing.

### Refining an approved diagram (edit, don't re-roll)

Gemini's image models have no reproducibility seed — resubmitting the same prompt does not reproduce the same image, it generates a new composition from scratch. When the user wants to refine, fix a label, adjust colors, or up-res a diagram they already approved, do NOT re-run `start_diagram_job` from text alone.

Instead, pass the approved diagram's PNG path back in as `reference_images=["<path to the prior output>"]`, and frame the prompt as a **surgical edit** (e.g., `"Keep the exact layout, components, and clean-line visual style from the reference image. Only change [X], sharpen the small monospace labels, and fix the spelling of '[Y]'."`). All registered models support reference conditioning: Gemini (`gemini-nano-banana-2.1`, `gemini-3.1-flash-lite-image`, `gemini-3-pro-image`) accepts up to 14 reference images, and `mai-image-2.7` accepts up to 5.

### When the user wants options: variants → pick → refine

When the user asks for choices ("give me a few options", "show me some takes on this"), do not fire repeated `start_diagram_job` calls. Author up to 5 DISTINCT compositions of the SAME diagram — vary the layout, grouping, and emphasis, not the content. Five different diagrams is wrong; five arrangements of one diagram is right.

1. Write one description per composition. Each keeps the user's content intact and states what that take changes (e.g., "left-to-right pipeline with the queue as the focal element" vs. "hub-and-spoke centered on the API gateway").
2. Call `start_variant_job(descriptions=[...])` with the same `audience` prose and inferred `aspect_ratio` you'd pass to `start_diagram_job`. Leave `model` (`gemini-3.1-flash-lite-image`) and `resolution` (`1K`) at their defaults for ultra-fast candidate generation.
3. Poll `check_job_status` every ~10s. On completion the `variant <i>: <path>` lines are in input order, so path *i* is your composition *i*.
4. Present the results and recommend one, with a one-line reason. The human confirms the pick. When running headless (no human to ask), proceed with your recommendation.
5. Render the final high-detail output with `gemini-nano-banana-2.1`: `start_diagram_job(description, model="gemini-nano-banana-2.1", resolution="2K", thinking_level="high", reference_images=["<picked path>"], audience=...)` (or `resolution="4K"` for dense schematics). Frame the prompt to preserve the chosen layout while upgrading linework, typography, and detail.

If some variants fail, the job still completes with the ones that saved (`k/n variants saved`); present those. Only zero successes reports `failed`.

### Model constraints

By default, omit `model` for single-image jobs (`gemini-nano-banana-2.1`, supporting all 14 ratios, `512px/1K/2K/4K`, up to 14 reference images, and `thinking_level` in `minimal/medium/high`), and omit `model` on `start_variant_job` (`gemini-3.1-flash-lite-image`, fast `1K`-only draft generator across all 14 ratios, no `thinking_level`). Pass `model="gemini-3-pro-image"` when you explicitly want Nano Banana Pro (10 standard ratios at `1K/2K/4K`, `"high"` thinking only).

Only if the user explicitly asks for MAI-Image-2.7, pass `model="mai-image-2.7"` AND constrain the canvas to `1K` or `2K` across the 7 supported ratios (`1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3`) with up to 5 reference images (no `21:9`, `4K`, or `thinking_level`).

After dispatching the job, poll `check_job_status` every ~10 seconds. Generation typically takes 30–60s. Surface the final result line to the user: either `Generated for <audience-name>, <ratio> <res> — saved to <path>`, or the failure reason verbatim.

## What this skill does NOT do

- Compose or edit the core subject description from scratch when the user hasn't told you what system to draw. The user (or the brainstorming skill) supplies the system content.
- Multi-audience or comparison diagrams. One diagram, one audience.
- Any caching or persistence of audience choices across calls. Each invocation is independent.
- Style controls beyond what the audience prose conveys (no `style="blueprint"` knob — register is in the prose).
