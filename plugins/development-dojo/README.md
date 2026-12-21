# development-dojo

Short rule sets for writing and reviewing code. Each one is a skill, called a stack pack, with a checklist that a reviewer can judge line by line. The plugin holds skills only: no hooks and no agents. It works on Claude Code, GitHub Copilot, Codex and pi.

## The packs

| Pack | Use it for | Rule ids |
|-|-|-|
| `code-minimalism-stack-pack` | Every code change, in any language: write the least code that works. Includes a table of what browsers, Node.js, Python and databases already ship | `min.1` to `min.4` |
| `python-stack-pack` | Python files and Python dependencies | `py.1` to `py.5` |
| `python-fastapi-stack-pack` | Code that uses FastAPI or Pydantic | `fapi.1` to `fapi.3` |
| `go-naming-stack-pack` | Names in Go code: packages, files, identifiers, receivers, errors | `goname.1` to `goname.18` |
| `go-htmx-stack-pack` | Go web apps that serve htmx: handlers, templates and htmx settings | `htmx.1` to `htmx.9` |
| `vue-stack-pack` | Vue components and composables | `vue.1` to `vue.9` |
| `angular-stack-pack` | Angular components, directives, pipes, services and templates | `ng.1` to `ng.6` |

The agent picks packs from their descriptions. With [steward-delegation](https://github.com/Engen-Tech/plugin-marketplace) installed, the main agent and its subagents are also told to load the packs that match the work and to check it against the checklists before they report.

## Install

```
claude plugin install development-dojo@engen-tech --scope user
copilot plugin install development-dojo@engen-tech
codex plugin add development-dojo@engen-tech
```

pi gets it with the marketplace package: `pi install git:github.com/Engen-Tech/plugin-marketplace`. Add the marketplace first if you have not; the steward README shows how for each harness.

## Break a rule on purpose

Put the rule id and the reason in a comment where you do it:

```python
# PACK-OVERRIDE(py.3): one-file script, a settings object adds nothing
token = os.environ["TOKEN"]
```

If the file has no comments, or readers would see the marker, put it in the commit message. A reviewer judges the reason. An override without one counts as a miss.

## Write your own pack

A repo can hold its own packs, in the folder where your harness looks for project skills. A repo's pack replaces a plugin's pack of the same name; the two are not merged.

```markdown
---
name: billing-stack-pack
description: Rules for billing code. Use when writing, editing or reviewing files under services/billing.
---
## Applies when
The work changes files under `services/billing`.

## Review checklist
- [ ] bill.1 — Amounts are integers in the smallest currency unit.
- [ ] bill.2 — Every charge call passes an idempotency key.
```

- End the name with `-stack-pack`, and let the name say the topic on its own.
- Say in the description which files, dependency or kind of work the pack is for.
- Keep `Applies when` and `Review checklist`. Other sections, such as `Do` and `Don't`, are optional and are not judged.
- Write one obligation per rule, and say what counts as a miss. Agents find the gap in a vague rule. A reviewer must be able to judge it by reading, without running anything.
- Give each pack its own prefix. Never use an id again for a different rule.
- Keep `SKILL.md` under 3,500 bytes and put longer material in `references/`.
