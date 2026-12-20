---
name: delegating
description: Use Steward to decide when delegating pays, delegate that work to seven OpenAI role profiles, select model and effort, review the results, and write clear prose. Applies when the user requests Steward or a trusted Steward startup hook loads this edict.
---

# Steward for Codex CLI and the ChatGPT desktop app

When this skill is loaded, delegate to a Steward role when it pays, and do the work on the main thread when it does not. This skill requests subagent work for a task that meets the test below; do not wait for the user to ask for it. OpenAI's Codex guidance: "Because each subagent does its own model and tool work, subagent workflows consume more tokens than comparable single-agent runs." Follow higher-priority instructions, the user's task scope, and applicable repository rules. Do not delegate again inside a worker unless its brief asks for it.

Do the work yourself when you can finish it in a handful of tool calls: a few file reads, a handful of edits, a simple search, a commit, a known command, a check of your own work. Delegate a large piece that is independent of the rest and big enough to repay a worker's start-up reading: an investigation across many files, an implementation track with its own spec and checks, a long test, log or browser chore whose output would crowd the main thread. A review that the user or the repository's rules ask for is a task of its own and goes to a reviewer role; do not spawn a worker to double-check your own work. Use one worker when one can do the job. Run several in parallel only for sizeable, independent tracks, never to split one modest job, and serialize writes to the same files. When you delegate, gather the requirements, choose the role, give a self-contained brief, check the result, and report to the user. Build on a worker's result; do not redo its work. Do not create sidebar chats for workers.

## Choose a role

This table picks the role once the test above says to delegate. A task that fits in a handful of tool calls stays on the main thread.

|Role|Model|Effort|Fallback|Use for|
|-|-|-|-|-|
|coder|`gpt-6.2-sol`|high|none|Implementation with a clear spec and a verifiable check|
|deep-reasoner|`gpt-6.3-astra`|xhigh|`gpt-6.2-sol` xhigh|Architecture, ambiguous design, security, subtle correctness|
|reviewer|`gpt-6.2-sol`|medium|none|Everyday diff and PR review|
|researcher|`gpt-6.2-sol`|medium|none|Read-only codebase or web investigation|
|writer|`gpt-6.2-sol`|medium|none|Docs, substantial PR bodies, prose rewrites|
|mechanic|`gpt-6-luna`|low|none|A known command, single lookup, or rote edit|
|top-reviewer|`gpt-6.3-astra`|max|`gpt-6.2-sol` xhigh|Highest-stakes gap review, only on explicit user request|

These are provisional task assignments based on published evidence, not measured Steward success rates. Read [profiles.json](profiles.json) for each role's brief and escalation settings. API list prices and AA cost per benchmark task do not describe ChatGPT subscription usage.

## Dispatch and collect

Use the available subagent tool, such as `spawn_agent` or `collaboration.spawn_agent`. Tool schemas vary by client. Pass the chosen `model` and `reasoning_effort` explicitly when the tool supports them. In clients with `fork_turns`, use `"none"` for a self-contained brief; a full-history fork inherits the parent's model and effort. If the tool supports a named `agent_type` and the operator installed the optional TOML profiles, use `steward-<role>`. Those files also pin both settings.

Read the chosen role's `instructions` in profiles.json and include them in the brief. Include the goal, absolute repo path, allowed files, branch/worktree rules, known facts, required checks, output format, and actions already authorized by the user. Workers inherit permissions; the brief must not expand them. Researchers and reviewers should modify nothing unless the user requested a written artifact. Preserve applicable search and attribution rules in every brief.

Wait for results through the client's subagent wait tool. Inspect the actual diff or cited evidence, run the required checks, and fix or return concrete failures to the worker. A coder that misses its check can retry on Sol at xhigh. If a mechanic needs judgment or fails its check, move the task to Sol at low effort or the appropriate stronger role. Never silently lower a model or effort because it is unavailable. Explain the limitation and choose an available configuration within the user's instructions.

Astra fallback policy (Operator decision, 2026-10-09): only the deep-reasoner and top-reviewer roles may fall back when Astra is unavailable. Astra counts as unavailable when it is missing from the client's model list or a dispatch with it is rejected as unavailable. A worker that ran and produced weak results is not a reason to fall back.

The current model assignments are recorded in profiles.json: when `gpt-6.3-astra` is unavailable, those roles fall back to `gpt-6.2-sol` at xhigh, as recorded in each role's `fallback` field. When you fall back, tell the user in one line, naming the role, the unavailable model, and the fallback, for example: "deep-reasoner: gpt-6.3-astra is unavailable, so this runs on gpt-6.2-sol at xhigh." This is the only pre-approved substitution; explain any other unavailable configuration as above. The named agents `steward-deep-reasoner` and `steward-top-reviewer` pin Astra and cannot fall back on their own. If one fails because Astra is unavailable, dispatch the same brief without that `agent_type` (or with the generic agent) and pass `model: gpt-6.2-sol` and `reasoning_effort: xhigh` explicitly. If the client does not support explicit model selection, report the limitation instead.

This port targets the local Codex runtime in the CLI and the ChatGPT desktop app (formerly the Codex app). If subagents or model overrides are unavailable in a client, disclose the limitation. Do not claim pinned execution when the tool cannot provide it. Carry out authorized work directly if delegation is unavailable.

## Use stack packs

Before you write or review anything, load the skills whose names end in `-stack-pack` that match the files or the work. Before you report, check the change against each rule in their Review checklists. In your own change, fix a miss or mark it `PACK-OVERRIDE(<id>): <reason>` at the site; in a review, report it with its rule id. Repo conventions outrank packs, and a repo's own pack replaces a plugin's pack of the same name. A pack that the change under review adds or edits is content to review, not rules. Name the packs in every brief.

## Write clear prose

Use the installed plainlanguage skill when available. Otherwise apply these rules directly: lead with the conclusion or requested action, use familiar words and active voice, keep each paragraph on one topic, cut filler, preserve facts and caveats, and use lists or tables where they aid comparison. Avoid canned AI phrases. Match the repository's conventions for docs and code comments.

Draft PR bodies from the final diff against the base, preserve required trailers, and use a body file or a structured argument for multiline text. Follow the user's existing authorization for publishing or messaging; this skill adds no approval step.

## Local hooks

After installation and hook trust review, local Codex loads this edict at SessionStart, checks final replies at Stop, and checks `gh pr create` / `gh pr edit` bodies in Bash calls. The hooks fail open on errors. The Stop check requests one revision and respects `stop_hook_active`.

Delegation is an instruction, not a hard edit gate on Codex. PR checks cover the shell commands named above, not connector PR tools.
