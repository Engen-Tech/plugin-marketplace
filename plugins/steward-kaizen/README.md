# steward-kaizen

steward-kaizen improves stack packs from the overrides that keep coming back. A stack pack is a skill named `<topic>-stack-pack` with a short checklist of rules. Code that breaks a rule on purpose says so in a comment:

```python
# PACK-OVERRIDE(bill.2): the gateway sets the key
gateway.charge(order)
```

When several places give the same reason, kaizen finds out what that means: the code should change, the exceptions are fine, a rule is missing, or a rule is unclear or asks too much.

It adds a missing rule to the repo's own pack. It never changes, removes or loosens a rule; you get that as a proposal.

It works on Claude Code, GitHub Copilot, Codex and pi, with or without git. It does not run on Windows. There are no hooks, and nothing runs unless you ask.

## Install

The plugin installs from the Engen-Tech marketplace, [Engen-Tech/plugin-marketplace](https://github.com/Engen-Tech/plugin-marketplace). It needs `python3` (3.9 or later) on PATH. Add the marketplace first if you have not; the steward README shows how for each harness.

```
claude plugin install steward-kaizen@engen-tech --scope user
copilot plugin install steward-kaizen@engen-tech
codex plugin add steward-kaizen@engen-tech
```

pi gets it with the marketplace package: `pi install git:github.com/Engen-Tech/plugin-marketplace`.

## Use it

Ask the agent:

- "Run kaizen on this repo."
- "Use kaizen to add this lesson to the billing pack: a refund names the charge it belongs to."

The agent lists the markers, groups the reasons, adds or proposes rules, and reports. Added rules stay in the working tree for you to review and commit. To undo one, delete its line from every copy of the pack.

## What counts as evidence

- **A marker in a comment**, in the files that git tracks or would track. In a Markdown or other text file only an HTML comment outside a code block counts. Markers in quotes, in packs, with a placeholder or without a reason are listed apart with their places.
- **Copies** of a file with the same marker in the same surroundings count once.
- **Repeated** means at least two markers with the same reason, from at least two commits. With less than that, or without git, you get candidates and no edit.

You can hand the agent a lesson without any marker. It shows you the rule and the places that it would flag, and adds it after you agree.

## Which packs it can change

Packs in `.claude/skills`, `.agents/skills`, `.github/skills` and `.pi/skills` in the root of the repo. Tell the agent about a pack in another folder of the repo. All copies of a pack get the same line, or none does.

A pack from a plugin is never changed. You get the text to send to its owner, or a sentence for your repo's agent instructions.

## The two safeguards

- **`add`** is the only command that writes to a pack. It appends one line to the checklist and gives it an id that was never used before in any pack, as far as the repo's files and git history show. It refuses, among others, a pack outside the repo, copies that differ, a pack of 3,500 bytes or more, and text that contains something like a rule id, such as `bill.2`. That includes `python3.9`; write "Python 3.9".
- **`check`** ends each run. It fails and names the pack and the rule when anything else in the repo's packs changed since the start: another wording, a removed rule, a narrower `Applies when`.

## Limits

- The script does not judge whether a rule is good or whether it loosens another one. The agent does, and you review the diff.
- An agent can ignore the skill and edit a pack by hand. `check` notices that when it runs; nothing forces an agent to run it.
- Binary files and files over 1 MB are not read. The output says how many were skipped. A marker in a line over 5,000 characters is listed apart. The commit of a marker whose text changed in over 100 commits is given as unknown.
- The script recognises comments by their signs, not by parsing the language. A marker in a multi-line string, or in code after a string that holds `/*` or `<!--`, can count as one in a comment.
- Codex keeps `.agents` read-only in its sandbox, so it asks for approval before `add` can write there. Where nobody can approve, as in a plain `codex exec`, the rule is reported and not added.
- In a shallow clone the origin of a marker is unknown, and an id that only the missing history knows could come back. `add` warns about that.
- A reason that goes on over several lines is shown up to the end of its first line. The agent reads the rest at the place.
- The origin is looked up for at most 200 markers in one run.

A run keeps its copies of the packs in `.steward/kaizen/` in the repo, which git ignores. The next start removes runs older than seven days.

## Development

```
python3 -m unittest discover -s plugins/steward-kaizen/tests
claude --plugin-dir /path/to/steward/plugins/steward-kaizen
```
