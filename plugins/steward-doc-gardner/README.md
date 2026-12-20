# steward-doc-gardner

steward-doc-gardner corrects documentation that no longer matches the code: paths and commands that are gone, descriptions of old behavior, "not yet" for things that exist, and changed behavior that no doc mentions.

It leaves records alone. A dated research note, a plan or a decision says what was true on its day, and later code does not make it wrong. A script does the writing, and it refuses to change a record or a section with a date in it.

The plugin holds one skill, `doc-gardner`: no hooks and no agents. It works on Claude Code, GitHub Copilot, Codex and pi, in any folder, with or without git. It does not run on Windows.

## Install

It needs `python3` (3.9 or later) on PATH.

```
claude plugin install steward-doc-gardner@engen-tech --scope user
copilot plugin install steward-doc-gardner@engen-tech
codex plugin add steward-doc-gardner@engen-tech
```

pi gets it with the marketplace package: `pi install git:github.com/Engen-Tech/plugin-marketplace`. Add the marketplace first if you have not; the steward README shows how for each harness.

## Use it

Ask for it: "check the docs against the last three commits", or "correct the docs of this repo". Dead links and "not yet" for things that exist are corrected in every living doc, also when you name a change. To have it run after every piece of work, say so in the repo's `AGENTS.md` or `CLAUDE.md`.

1. The script copies the living docs to a run folder and lists the links in them that lead nowhere.
2. A fresh subagent reads the code and corrects the copies. Where the harness has no subagents, the main agent does it.
3. The script writes the corrected copies to the real docs and prints the diff.
4. You get a report: every correction with its evidence, what was left and why, and the script's closing lines. The closing lines say which files were written or refused, which links are still broken, and what was held back.

The changes stay in your working tree. Review the diff: the script checks where the agent writes, not whether it is right.

The agent can undo a run. You can too: `python3 <script> undo <run>`, where the script is `skills/doc-gardner/scripts/doc_gardner.py` in the plugin's folder. Docs that you edited after the run stay as they are.

## What counts as a record

**Docs** are `.md`, `.mdx`, `.markdown`, `.rst`, `.adoc` and `.txt` files that git tracks or would track. Without git the script walks the folder. These are not docs, and the script does not list them:

- files in hidden folders, in dependency and build folders (`node_modules`, `vendor`, `dist`, `build`, `target`, virtual environments) and in skill folders, which hold a `SKILL.md`;
- links, and anything behind one.

Licences, files over 1 MB, and files that are not plain text are left out and listed by name.

**A doc is a record when**

| Rule | Example |
|-|-|
| its name, or a folder above it, carries a date | `notes/2026-10-31-wiring.md`, `log/20261031/a.md` |
| a folder above it is named `adr`, `adrs`, `archive`, `decisions`, `design-docs`, `designs`, `incidents`, `plans`, `postmortems`, `proposals`, `research`, `rfcs`, `roadmap` or `specs` | `docs/plans/search.md` |
| it is, or lies in a folder named as, a changelog, release notes, changes, history or news | `CHANGELOG.md`, `release-notes/v2.md` |
| one of its first 20 lines is a `Key: value` line with a date, and the key says when something was written, found or decided | `Status: approved, 2026-12-20` |

Such a key holds one of these words: `status`, `date`, `dated`, `created`, `written`, `published`, `recorded`, `reported`, `found`, `observed`, `measured`, `tested`, `proposed`, `decided`, `decision`, `approved`, `accepted`, `adopted`, `superseded`. Keys that say when a living doc was last touched do not count: `updated`, `last_updated`, `last_reviewed`, `last_verified` and `lastmod`.

**A section in a living doc is a record** when its heading or text carries a date. It stays byte for byte, and a dated heading covers its subsections too. Dates in fenced code do not count, nor does a line with one of the update keys above, in front matter or in the first 20 lines. A `.txt` file, or a doc without headings, is one section.

A date is `2026-10-31`, `10/31/2026`, `31.10.2026`, `31 October 2026` or `October 31, 2026`, also with `-`, `/` or `.` between the numbers and with a short month name. A date without a day or a year does not count, nor does a version such as `2026.1.5`. In a section's text, a date that is part of a path or file name does not count, so a link to `plans/2026-10-31-search.md` locks nothing.

You can ask for a record to be brought up to date. The agent then adds a section with today's date at the end, and keeps the old text.

## Correct the rules for your repo

The rules hold back too much rather than too little. Look at what the first report held back, and add `.steward/doc-gardner.json` where a rule is wrong:

```json
{
  "living": ["docs/roadmap/**"],
  "records": ["docs/benchmarks/**"],
  "skip": ["docs/generated/**"]
}
```

- **`living`**: none of the rules above count for these files, the ones for dated sections and licences included.
- **`records`**: these files are records.
- **`skip`**: these files are not docs. The script does not watch them either.

`skip` wins over `records`, and `records` over `living`. Paths are relative to the root. `*` and `?` stay within one folder name, `**` stands for any number of folders, and `dir/` means everything below it. The script does not start while the file is not valid.

## When somebody writes past the script

An agent can still edit a real doc by hand. `apply` compares every record and dated section with its state at the start, and fails when one is different, also when no copy changed. It names the file and the section. It does not put the text back, because the edit may be yours.

If you edit a living doc during a run, your edit stays. The script refuses the correction for that doc and says so.

## Limits

- It does not prove that a correction is right. You review the diff.
- Nothing forces an agent to run `apply`. Without it nobody notices an edit by hand.
- The gardner reads code and does not run it. It does not read docs outside the repo.
- It corrects docs that exist. It creates, moves and deletes none.
- The script does not report a new file that somebody adds to the real docs during a run.
- In `.rst` and `.txt` files a date in a code block counts too.
- The script finds broken links in Markdown files only, and only links to files and folders of the repo. It also lists a link whose target a website build makes later. The gardner looks for everything else by reading.

Runs are in `.steward/doc-gardner/` in the repo and ignore themselves in git. `start` removes runs that were not used for seven days.

## Development

```
python3 -m unittest discover -s plugins/steward-doc-gardner/tests
claude --plugin-dir /path/to/steward/plugins/steward-doc-gardner
```
