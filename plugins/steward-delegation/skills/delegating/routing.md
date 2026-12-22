# Routing knowledge base

Routing knowledge base for the orchestrator. WHICH model and effort to pick is here; HOW to set it is in "Model and effort mechanics" below. Models and prices are as of 2026-12-21. The evidence tables are in the steward repository: `docs/evaluations/2026-12-21-claude-5-6-model-assignment-evidence.md` (Opus 5.6, Sonnet 5.6, Fable 5.2) and `docs/evaluations/2026-10-09-model-assignment-evidence.md` (Haiku 5.5).

## Cost ranking (per MTok, input / output / cache read), cheapest to dearest
| Model | Input | Output | Cache read |
|-|-|-|-|
| Haiku 5.5 | $0.10 (over 100K-token prompts: $0.50) | $0.50 ($2.50) | $0.01 ($0.05) |
| Sonnet 5.6 | $2 | $10 | $0.10 |
| Opus 5.6 | $4 | $20 | $0.20 |
| Fable 5.2 = Mythos 5.2 | $8 | $40 | $0.20 |

Sources: anthropic.com/claude-opus-5-6-and-sonnet-5-6, anthropic.com/claude-fable-and-mythos-5-2, anthropic.com/claude-haiku-5-5.

Per token, Sonnet is 2x cheaper than Opus, and Opus is 2x cheaper than Fable except on cache reads, where they tie. Haiku is 20x cheaper than Sonnet on input and output and 10x on cache reads below 100K prompt tokens, 4x and 2x above. Delegation pays only when the piece is large enough to repay the subagent's start-up reading (rule 1 of the edict); running it on a cheaper model lowers the cost further.

Price per token is not price per task. On Artificial Analysis's index, Opus 5.6 at low scores 58.7 for $1.42 and Sonnet 5.6 at high scores 54.2 for $1.40. When a Sonnet profile falls short on hard work, move the task to an Opus profile instead of raising Sonnet's effort.

The Claude Code profiles use aliases (haiku, sonnet, opus, fable), so they track each machine's current model and this table can drift. Re-check before quoting a number.

## Opus 5.6 (launched 2026-12-21)
- Model id `claude-opus-5-6`; 1M context, 128K max output; thinking always on; efforts low to max, API default `medium`.
- Effort changes the score little below max: index 58.7 at low, 58.9 at medium, 61.2 at high, 62.0 at xhigh, 64.8 at max, for $1.42, $1.58, $2.12, $3.35 and $11.37 per task. Opus 5.5 scored 44.7 at medium and 55.1 at max.
- Anthropic's effort page: "Start with `medium`, the default ... Use a higher level where the gain in quality is worth the cost."
- It needs 30-day data retention. An organization with zero data retention that Anthropic has not approved gets a 400; keep `claude-opus-5-5` there.
- Safeguards can move a flagged request to an older model. In Claude Code, a request flagged for cybersecurity runs on Opus 4.8. A security review by the deep-reasoner can hit this, so check which model answered when a security result looks thin.

### Coder on Opus 5.6 medium
Inside Claude Code, Opus 5.6 at medium scores 57.6 on Artificial Analysis's Coding Agent Index for $1.64 per task. Opus 5.5 at medium scored 46.8 for $1.88. Neighbouring choices do not beat it:
- low scores 57.5 for $1.56, but drops from 62.6% to 58.6% on Terminal-Bench 4.1;
- high adds 1.1 points for 26% more cost;
- Sonnet 5.6 at xhigh scores 57.2 for $1.68, so it costs the same and takes longer; at high it scores 53.6 for $1.00.

If a `steward-delegation:coder-opus-medium` run misses its gate, escalate in one step: rerun the same profile (its frontmatter effort stands) and flag the miss to the deep-reasoner, or hand the task to `steward-delegation:deep-reasoner-opus-xhigh` directly.

### Deep-reasoner on Opus 5.6 xhigh
xhigh is the highest level steward allows for Opus, and it is still Opus 5.6's best score below max on the index (62.0), the Coding Agent Index (59.7) and FrontierCode 2.0 (57.6%). It matches Fable 5.2 at max (61.6) at about a tenth of the cost per task. The gain over high is small: about 1 point for 50 to 60% more. Keep the profile for the hardest work.

For code review alone, xhigh is not clearly better than high: CodeRabbit measured 78.1% of critical bugs caught at xhigh against 85.1% at high, while MacroscopeBench scores xhigh 83.5 against 82.3.

## Sonnet 5.6 (launched 2026-12-21)
- Model id `claude-sonnet-5-6`; 1M context, 128K max output; thinking always on; efforts low to max, API default `medium` (Sonnet 5.5's was `high`). The profiles set effort explicitly, so the default does not affect them.
- Unlike Opus, effort matters: index 45.9 at low, 49.1 at medium, 54.2 at high, 57.4 at xhigh, for $0.55, $0.73, $1.40 and $2.80 per task. Sonnet 5.5 scored 23.1, 27.9, 37.7 and 46.4.
- Anthropic's effort page: "At `low`, the model uses fewer tokens but checks its work less."

### Reviewer on Sonnet 5.6 high (operator decision 2026-10-11, re-checked 2026-12-21)
Everyday diff review stays on `steward-delegation:reviewer-sonnet-high`. Diffs touching auth, payments, concurrency or data migrations, and other security-sensitive or high-stakes diffs, go to `steward-delegation:deep-reasoner-opus-xhigh`.
- MacroscopeBench: Sonnet 5.6 at high scores 83.6 for $0.75 per review. Opus 5.6 scores 82.3 at high for $1.27 and 83.5 at xhigh for $2.09. Sonnet 5.5 at high scored 67.6.
- Effort: on MacroscopeBench, going from medium to high raises recall from 74.3% to 78.0% for $0.25 more. CodeRabbit found no gain from effort (70.3% of known issues at low, medium and high).
- CodeRabbit, known issues caught at high: Opus 75.5%, Sonnet 70.3%. Critical bugs: Opus 85.1%, Sonnet 77.3%. The deep-reasoner runs at xhigh, though, where CodeRabbit measured 78.1% of critical bugs, about level with Sonnet at high, and MacroscopeBench also scores the two level. So the high-stakes route rests on the operator's decision, not on a measured lead at xhigh.
- Expect more comments. In CodeRabbit's test Sonnet 5.6 posted 18.8 per pull request at high, against 10.4 for Sonnet 5.5, and 38.4% matched a known issue. Check a finding against the code before acting on it.
- Gap: both benchmarks belong to vendors that sell code review.

### Researcher on Sonnet 5.6 low
On SWE-Atlas-QnA, which asks questions about an existing codebase, Sonnet 5.6 scores 48.4% at low for $0.51 per task and 51.3% at medium for $0.66. Low keeps most of the result for less, and beats Sonnet 5.5 at medium (42.5%). Haiku 5.5 scores 33.9% even at max. Two limits to put in a brief:
- Sonnet 5.6 can stop searching too early when an answer is hard to find. Give a question like that to `steward-delegation:deep-reasoner-opus-xhigh`.
- It can also make many search calls for one question, so state when to stop.

### Writer on Sonnet 5.6 medium
Sonnet 5.6 scores below Sonnet 5.5 on two tests of long knowledge work: AA-Briefcase 1732 against 1804, and GDPval-AA 1801 against 1838. Both ran at max. No result exists at medium, where Sonnet 5.6 leads on the general index by 21 points, so the profile moves with the alias. If a draft leaves out facts from its brief, treat it as this known weakness and check the draft against the source.

## Haiku 5.5 (launched 2026-10-07, cited: anthropic.com/claude-haiku-5-5, platform.claude.com/docs/en/build-with-claude/effort, fetched 2026-10-08)
- Model id `claude-haiku-5-5`; 1M context, 128K max output; the first Haiku with effort levels, all five (low, medium, high, xhigh, max); default effort `medium`.
- Two price cards: $0.10/$0.50, cache reads $0.01 for prompts up to 100K tokens; $0.50/$2.50, cache reads $0.05 for prompts over 100K tokens.
- Fit, in Anthropic's words: "best suited to more narrowly scoped tasks ... like compaction, summarization, or subagent work".
- Effort guidance: "Start with `medium` for most work, including agentic coding ... In long agent prompts, the model is more likely to skip a search, stop early, or skip a check at `low`". A bare steward subagent prompt is about 55K tokens, which is a long agent prompt, so the mechanic is pinned at medium, not low.
- Local probe, 2026-10-08: the same rename-and-test task gave a byte-identical correct diff on Haiku low (2 runs), medium (2), high (1) and Sonnet 5.5 low (1), at $0.011 to $0.013 input-side cost per Haiku run against $0.136 for Sonnet low, at the same wall time, with no request over 100K.

## Top reviewer on Opus xhigh; Opus never at max (operator decision 2026-10-12)
The operator decided on 2026-10-12: "Opus max must never be used." "max will always be opus 5.5 xhigh." The rule covers every Claude Opus, so the top reviewer runs Opus 5.6 at xhigh on Claude Code (`steward-delegation:reviewer-opus-max`, `effort: xhigh`), pi (`steward.top-reviewer`, `thinking: xhigh`) and GitHub Copilot (`steward-delegation:top-reviewer`, `reasoning_effort: xhigh`).
- Claude Opus never runs at max effort or thinking. Where a brief, a skill or the operator names max for Opus, use xhigh. Each edict states this rule; `plugins/steward-delegation/tests/test_no_opus_max.py` checks the profiles, the edicts and this file; the repo root's `tests/test_no_opus_max.py` checks the onboarding template, the README, this repo's `.pi/settings.json` and the example plans.
- The numbers support the rule on 5.6: max adds 2.8 index points over xhigh for 3.4x the cost per task, and 0.1 points on the Coding Agent Index for 3.5x.
- The Claude Code profile keeps the name `reviewer-opus-max`. Renaming would break saved briefs, and Claude Code has no profile aliases.
- The top reviewer and `steward-delegation:deep-reasoner-opus-xhigh` share model and effort. The top reviewer stays a separate profile for its role: a gap-review prompt, used on the operator's request or when a deep-reasoner pass is not enough.
- Fable 5.2 is not pinned to any profile. A request for Fable by name runs the top reviewer with a per-call Fable model at the level the operator names (`xhigh` if none). Opus 5.6 at xhigh scores 62.0 on the index against 61.6 for Fable 5.2 at max, and 83.5 against 78.5 on MacroscopeBench, both at xhigh.
- Nothing public tests dense plan or spec review, the profile's actual job.
- Codex has its own [top-reviewer profile](../../codex/skills/delegating/SKILL.md#choose-a-role).

## Browser chores on Haiku 5.5 (operator decision 2026-10-12)
Ad-hoc browser chores (open a page, read, click, fill, count, screenshot via a CDP/chrome-devtools MCP server or playwright-cli) go to `steward-delegation:mechanic-haiku-medium` with a turn cap in the brief, not to the main thread.
- The subagent returns a short answer plus the evidence it saw: the URL, the page title, and the element text or counts. It never returns full snapshots.
- It hands back to the main thread for login walls and 2FA, for payment or destructive clicks, and for any flow that fails twice.
- Long multi-step flows and flaky dynamic UIs go to a stronger profile: `steward-delegation:researcher-sonnet-low` for read-only flows, `steward-delegation:coder-opus-medium` when the flow changes something.

Basis (all read 2026-10-12):
- Anthropic's Haiku 5.5 launch post, https://www.anthropic.com/claude-haiku-5-5 (2026-10-07): it "works especially well for speed-sensitive tasks like live customer support and browser use", "pairs well with Opus 5.5 and Sonnet 5.5 as a subagent", and is "best suited to more narrowly scoped tasks". OSWorld 2.1 offline subset: Haiku 5.5 72.4%, Sonnet 5.5 83.9%. Terminal-Bench 4.0: Haiku 39.2%, Sonnet 70.6%. Those gaps are why long or flaky flows go to a stronger profile.
- Claude Code subagent docs, https://code.claude.com/docs/en/sub-agents: the subagent "does that work in its own context and returns only the summary". Page snapshots stay in the subagent's context instead of the main thread's.
- Anthropic Help Center, https://support.claude.com/en/articles/14552983-models-usage-and-limits-in-claude-code: Opus "uses meaningfully more of your quota", and Haiku is for "quick mechanical work".
- Checkly, https://www.checklyhq.com/blog/mcp-vs-cli-token-efficiency/ (2026-07-30): Playwright MCP and playwright-cli measured at "more or less the same token consumption" (45-50k tokens for one task). Picking one tool over the other saves little; moving the work off the main thread is the main saving.

## Retirement floors
Not sooner than, from platform.claude.com/docs/en/about-claude/model-deprecations, read 2026-12-21: Opus 5.6 2027-12-21, Fable 5.2 2027-11-09. Sonnet 5.6 is reported as 2027-12-21.

## Pinned profiles (in the steward-delegation plugin `agents/` directory), delegate by subagent_type
- **steward-delegation:coder-opus-medium** (opus, medium): pure implementation with spec and tests (TDD), well-defined bug fixes, approved plans. See "Coder on Opus 5.6 medium" above.
- **steward-delegation:deep-reasoner-opus-xhigh** (opus, xhigh): architecture, ambiguous design, cross-repo synthesis/plans, security review, high-stakes/subtle code review. Escalate to the main thread only if it falls short.
- **steward-delegation:reviewer-sonnet-high** (sonnet, high): everyday code review of a diff/PR; diffs touching auth, payments, concurrency or data migrations go to steward-delegation:deep-reasoner-opus-xhigh.
- **steward-delegation:researcher-sonnet-low** (sonnet, low): thorough read-only investigation/search, plan inputs, findings docs.
- **steward-delegation:writer-sonnet-medium** (sonnet, medium): docs, README sections, substantive PR bodies, plain-language rewrites.
- **steward-delegation:mechanic-haiku-medium** (haiku, medium): single lookups, rote edits, file ops, running known commands, status collation, trivial PR one-liners. See "Haiku 5.5" above.
- **steward-delegation:reviewer-opus-max** (opus, xhigh): highest-stakes gap reviews of plans/specs; use on the operator's request or when a deep-reasoner pass is not enough. Claude Opus never runs at max, whatever the name says. Fable runs only by per-call `model: fable` override on the operator's request. See "Top reviewer on Opus xhigh; Opus never at max" above.

## Rubric (task to profile)
This table picks the profile once rule 1 of the edict says to delegate. A row's task that fits in a handful of tool calls stays on the main thread.

| Task | Profile |
|-|-|
| Pure coding, spec+tests (TDD) | steward-delegation:coder-opus-medium (steward-delegation:mechanic-haiku-medium if single trivial file) |
| Refactor / simplify | steward-delegation:coder-opus-medium (steward-delegation:mechanic-haiku-medium for small rote refactors) |
| Deep architecture / ambiguous design | steward-delegation:deep-reasoner-opus-xhigh, escalate to main thread if short |
| Cross-repo synthesis / plan writing | steward-delegation:deep-reasoner-opus-xhigh (or a coordinator plus sonnet workers if huge and splittable) |
| Read-only investigation / search | steward-delegation:researcher-sonnet-low (steward-delegation:mechanic-haiku-medium for one targeted lookup) |
| Code review | steward-delegation:reviewer-sonnet-high (steward-delegation:deep-reasoner-opus-xhigh for auth, payments, concurrency, data migrations, or other high-stakes/complex) |
| Security review | steward-delegation:deep-reasoner-opus-xhigh |
| Mechanical edits / file ops | steward-delegation:mechanic-haiku-medium |
| Docs / prose | steward-delegation:writer-sonnet-medium (steward-delegation:mechanic-haiku-medium for short) |
| PR-body drafting | steward-delegation:writer-sonnet-medium (steward-delegation:mechanic-haiku-medium for trivial diffs) |
| Status / collation | steward-delegation:mechanic-haiku-medium (steward-delegation:researcher-sonnet-low if reconciling conflicting reports) |
| Ad-hoc browser chores (open a page, read, click, fill, count, screenshot via a CDP/chrome-devtools MCP server or playwright-cli) | steward-delegation:mechanic-haiku-medium with a turn cap in the brief (steward-delegation:researcher-sonnet-low or steward-delegation:coder-opus-medium for long multi-step flows or flaky dynamic UIs) |

Browser chores: the subagent returns a short answer plus the evidence it saw (URL, page title, the element text or counts), never full snapshots. It hands back to the main thread for login walls and 2FA, payment or destructive clicks, and any flow that fails twice. See "Browser chores on Haiku 5.5" above.

## Keep it inline on the main thread when
one dependent chain fits a single context with no splittable pieces; every step needs frontier judgment; the context is already resident in the orchestrator thread; it is the final synthesis/arbitration the orchestrator owns; or there is no cheap way to verify a delegate's output.

## Caveats to remember (do not overclaim)
- The scores above are public benchmarks read on the 5.6 launch day. No steward profile has been measured on its own work with a 5.6 model; measure before promising a saving.
- Pinned profiles are the default source of effort. A per-call Agent `effort` (Claude Code 2.1.292+) overrides a profile's frontmatter effort, but pass it only when the edict, a skill, or the operator names a level; a per-call `model` alone leaves effort unchanged (see "Model and effort mechanics" below).
- Aliases checked 2026-12-21 on Claude Code 2.1.354 by running `claude -p --model <alias>` and reading the model id from the JSON output: `opus` ran `claude-opus-5-6`, `sonnet` ran `claude-sonnet-5-6`, `haiku` ran `claude-haiku-5-5`, `fable` ran `claude-fable-5-2`. The 5.6 models need 2.1.354 or later (code.claude.com/docs/en/model-config).
- An alias can resolve to an older model on another machine: an older Claude Code, a cloud provider, or an organization that has not allowed the new model. The env vars `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_FABLE_MODEL` override what an alias resolves to, and a full id in agent frontmatter overrides the alias too.

# Model and effort mechanics

Operational reference for choosing and setting a subagent's model and reasoning effort. Effort comes from the pinned profile's frontmatter by default; a per-call Agent `effort` parameter overrides it when a level is explicitly requested. Pair with the routing knowledge base above to decide WHICH model and effort; this section is HOW to set it. Sources: code.claude.com/docs/en/sub-agents.md and code.claude.com/docs/en/model-config.md (confirmed 2026-09-03; sub-agents page re-read 2026-10-11 for per-call effort), and the Claude Code changelog entry for 2.1.292. The earlier claim that effort is definition-only for subagents is outdated as of 2.1.292.

## Frontmatter keys (agent file in the steward-delegation plugin `agents/` directory)
Same YAML block:
- `model`: alias `sonnet` | `opus` | `haiku` | `fable`, OR a full id (for example `claude-sonnet-5-6`), OR `inherit`. The mechanic profile uses `haiku` as of 0.6.0.
- `effort`: `low` | `medium` | `high` | `xhigh` | `max` (which levels are valid is model-dependent).

Minimal example:
```markdown
---
name: example-profile-name
description: <when to use>
model: claude-sonnet-5-6
effort: xhigh
tools: <optional; omit to inherit all>
---
<system prompt>
```

## The rule that decides routing
**Pinned profiles are the default; per-call effort is for explicitly named levels.** Facts:
- code.claude.com/docs/en/sub-agents, "Choose an effort level" (read 2026-10-11): "To run a subagent at its own effort level, set the `effort` field in its definition. When you ask Claude to run a non-fork subagent at a specific effort level, it can also pass an `effort` parameter for that invocation. The parameter overrides the `effort` field and stays in effect when the subagent is resumed. The `CLAUDE_CODE_EFFORT_LEVEL` environment variable takes precedence over both. The per-invocation parameter requires Claude Code v2.1.292 or later."
- Same page, frontmatter table, `effort`: "Overrides the session effort level, but not the `CLAUDE_CODE_EFFORT_LEVEL` environment variable."
- Changelog 2.1.292: "Added an `effort` parameter to the Agent tool, so Claude runs a sub-agent at the effort level you ask for".
- The Agent tool's schema says to set `effort` only when the user, or instructions such as CLAUDE.md or a skill, explicitly ask for a level, never on the agent's own judgment, and that a fork ignores it.
- Local evidence 2026-10-08, Claude Code 2.1.295: runs of the mechanic profile, then named `mechanic-sonnet-low` in the steward plugin (frontmatter effort low; its name before 0.6.0 moved it to Haiku) with per-call `effort: medium` and `effort: high` recorded medium and high in their run logs, so the override works.

So:
- Delegate via `subagent_type` to a pinned profile; its frontmatter `model` and `effort` apply. Omit per-call `effort` unless the edict, a skill, or the operator names a level.
- When a level is named, pass `effort` on that call; it overrides the profile's frontmatter for that invocation and any resume.
- `model` can be overridden per-invocation (Agent tool `model`), and that override sits at the top of the model-resolution order. A per-call `model` alone does not change effort; the profile's frontmatter effort still applies. Example: the operator's Fable request runs as `subagent_type: steward-delegation:reviewer-opus-max`, `model: fable`, `effort: xhigh` (or the level the operator names).

## Independence and inheritance
- `model` and `effort` do not interact: overriding the model does not reset effort.
- `model: inherit` does not imply effort inherits. Effort inherits from the parent only when the `effort` key is omitted. Set both explicitly to be safe.

## Effort can be set four ways (for a subagent, highest precedence first)
1. Env `CLAUDE_CODE_EFFORT_LEVEL`: outranks both the per-call parameter and frontmatter (sub-agents page, quoted above).
2. Per-call Agent `effort` parameter: Claude Code 2.1.292+, overrides frontmatter, persists on resume, ignored by forks. Pass it only for an explicitly named level.
3. Agent-file frontmatter `effort:`: overrides the session effort level (use this for pinned profiles).
4. Session-level settings: `--effort` flag, `/effort` command, `settings.json` `effortLevel` or `modelSettings.<model>.effortLevel`. Their order relative to one another is not stated in the docs quoted here.

## Caveats
- Version note: before v2.1.251, `CLAUDE_CODE_SUBAGENT_MODEL` outranked both per-invocation `model` and frontmatter `model`; on current versions per-invocation `model` is top.
- `effort` frontmatter is ignored on the `--agent <name>` session-persona path while `model` still applies (community report GitHub #81677, v2.1.219/220; confirmed locally 2026-10-11 on Claude Code 2.1.296 with `settings.json` `effortLevel: xhigh`: `claude -p --agent steward-delegation:reviewer-opus-max` ran `claude-opus-5-5` at xhigh, while the same profile delegated through the Agent tool with no per-call `effort` ran `claude-opus-5-5` at max, read from each run's log). Normal Agent-tool subagents honor frontmatter effort over the session level. If a pinned profile seems to ignore effort, check which path launched it.

## How to apply this
When rule 1 of the edict says to delegate, delegate by `subagent_type` to the pinned profile agents in the steward-delegation plugin `agents/` directory (model and effort fixed) for the recurring task archetypes. Pass a per-call `effort` only when the edict, a skill, or the operator names a level; otherwise omit it so the profile's frontmatter effort stands. Use the Agent `model` override to swap a profile's model; it keeps the profile's effort unless `effort` is passed too. Do not use per-call `effort` to redesign escalation: after a missed gate, rerun the same profile or hand the task to the deep-reasoner.
