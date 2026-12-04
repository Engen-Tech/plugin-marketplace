# Engen-Tech plugin marketplace: design and build plan

Date: 2026-10-25. Status: build step 1 done (the skeleton in this repo); steps 2 and 3 on steward branch `marketplace-release`.
Repo: `github.com/Engen-Tech/plugin-marketplace`, public, GitHub only, no Forgejo copy (operator decided). Marketplace `name`: `engen-tech`; ids `steward-delegation@engen-tech`, `steward-prose-gate@engen-tech`, `steward-orchestration@engen-tech`, `plainlanguage@engen-tech` (operator decided).
Paths below are `steward ...` (`/mnt/agent-storage/vader/src/steward`, main 050887f), `common-skills ...`, `pi docs ...` (`earendil-pi packages/coding-agent/docs/`) and `FINDINGS.md` (`hatch docs/backlog/engen-tech-plugin-marketplace/FINDINGS.md`, background research only).

## The release rule

(operator decided) A release starts only when the operator pushes a release tag `<plugin>--v<version>` to the product repo. That push starts the product repo's pipeline, which builds the plugin's marketplace folder and pushes one commit to `Engen-Tech/plugin-marketplace` main. The release is that push. One tag releases exactly one plugin. Nothing else starts a release: no workflow in the marketplace, no `workflow_dispatch`, no schedule, no watcher, no detection of new tags or commits. Everything a release writes is a plain file in that one commit, so its diff is the release record, and a dry run shows the same commit before the tag is pushed.

## Scope

- In: steward-delegation, steward-prose-gate, steward-orchestration (from `TejGandham/steward`) and plainlanguage (from Forgejo `stackhouse/common-skills`) (operator decided).
- In, added 2026-11-26: stackwell, a Claude Code mod, from Forgejo `stackhouse/utils`, folder `stackwell/mod/` (operator decided). See "Stackwell (third product)".
- In, added 2026-12-04: etch, an MCP server plus one skill, from Forgejo `stackhouse/etch` (public mirror `TejGandham/etch`), plugin root = repo root (operator decided). See "Etch (fourth product)".
- The steward repo stops being a distribution point. Its catalogs keep only `steward` pinned to `v0.14.2`; its READMEs point here; its root `package.json` stays for local development (operator decided).
- Dependencies between plugins stay manual, with no `dependencies` field; the README lists the sets (operator decided).
- Non-goals: other products, including hatch, are not covered. No checks or CI inside the marketplace. No npm publishing.

## Facts this design rests on

| Fact | Source |
|-|-|
| Copilot CLI 1.0.99 reads `.claude-plugin/marketplace.json` and finds `.github/plugin/plugin.json` inside `plugins/<name>/` (debug log: Plugins loaded steward-delegation@steward, steward-prose-gate@steward) | steward docs/roadmap/plugin-split.md:533 |
| Codex CLI 0.164.0 installs `{"source":"local","path":"./plugins/<name>"}` from `.agents/plugins/marketplace.json`, loads a hooks-only plugin from the manifest's `codex/hooks.json`; `codex exec` skips untrusted plugin hooks silently | plugin-split.md:533 |
| Claude Code 2.1.310 installs relative-path entries and the plugins work from the plugin cache, all gates live-checked | plugin-split.md:533 |
| pi 1.4.0 loads a root `package.json` `pi` field with paths into subfolders and applies resource filters; pi cannot git-install a subfolder | plugin-split.md:235, :533; pi docs packages.md:59-74, :97-121 |
| Claude Code: a `version` in `plugin.json` wins over the catalog's, and `claude plugin validate` warns | FINDINGS.md:42 |
| The same plugin name from two marketplaces installs as two ids whose components collide | FINDINGS.md:43 |
| `skills: [plainlanguage]` in an agent preloads a plugin-installed plainlanguage | plugin-split.md:531 |
| pi keeps the first of two skills with one name and warns | pi docs skills.md:85 |
| Forgejo on brahma: `uses:` needs a full URL; runner label `ubuntu-latest`; common-skills has Actions enabled (API `has_actions: true`, 2026-10-25) | gringotts .forgejo/workflows/ci.yml:10-15 |
| The three `*--v0.15.0` tags are on GitHub at 050887f; steward has no workflow | `git ls-remote origin`, 2026-10-25 |

## Marketplace repo layout

```
.claude-plugin/marketplace.json   catalog "engen-tech" for Claude Code; Copilot reads it too
.agents/plugins/marketplace.json  catalog "engen-tech" for Codex
package.json                      the pi package: static fields plus the pi field (operator decided)
plugins.lock.json                 one entry per plugin
README.md                         install lines and plugin sets
LICENSE                           the Engen license (see "License")
assets/                           banner, social preview and logo (step 16)
docs/design.md                    this file
plugins/<name>/                   shipped files only
```

- No `scripts/`, `tests/` or workflows here (operator decided). No check lives here either (designer's call: every release validates the whole tree before it pushes, so a hand edit fails the next release, and anyone can re-check a lock entry with one `git rev-parse`).
- One catalog serves Claude Code and Copilot, so Copilot lists steward-orchestration, which is Claude Code only; the README says so (designer's call: a `.github/plugin/marketplace.json` only to hide one entry is a second file to keep in step, and the listing was harmless in plugin-split.md:533).

### Where each generated field comes from

| File | Entries | Fields |
|-|-|-|
| `.claude-plugin/marketplace.json` | every plugin | `name` = folder; `description` = `.claude-plugin/plugin.json` `description`; `source` = `"./plugins/<name>"`; no `version` (FINDINGS.md:42) |
| `.agents/plugins/marketplace.json` | plugins with `.codex-plugin/plugin.json` (orchestration has none, as today) | `name`; `source` = `{"source":"local","path":"./plugins/<name>"}`; `category` = manifest `interface.category`; `policy` = constant `{"installation":"AVAILABLE","authentication":"ON_INSTALL"}`, as steward .agents/plugins/marketplace.json:14-17 |
| `package.json` `pi` | plugins with pi resources | the lock's `pi` lists, each prefixed `./plugins/<name>/`; `agents` go under `subagents.agents` |

Static fields come from the skeleton and no release touches them: catalog `name` `engen-tech`, `owner` (`name` `Engen Inc.`, `url` `https://engen.tech`), the Claude catalog's `description` (added in step 1 to clear a `claude plugin validate` warning; branded in step 16), Codex `interface.displayName` `Engen Inc.`, and `package.json` `author` and `homepage`. The `package.json` copies the shape of steward package.json:1-18,36-38 (`private`, `keywords: ["pi-package"]`, `type: module`, `peerDependencies` `@earendil-works/pi-coding-agent: "*"`), with name `engen-tech-plugins` and a fixed `version` `1.0.0` that is not a release number (same rule as plugin-split.md:217).

### Lock file

`plugins.lock.json`: one JSON object keyed by plugin name (designer's call: keys make a duplicate entry impossible and keep a one-plugin diff small).

```json
{
  "steward-delegation": {
    "version": "1.0.0",
    "source": "https://github.com/TejGandham/steward",
    "tag": "steward-delegation--v1.0.0",
    "commit": "<40-hex commit the tag points at>",
    "tree": "<40-hex git tree id of plugins/steward-delegation>",
    "pi": {"extensions": ["pi/extensions/steward-delegation/index.ts"], "skills": ["pi/skills"], "agents": ["pi/agents"]}
  }
}
```

`tree` is git's own tree id (designer's call): no custom hash code, it covers file modes (`hooks/delegation_hook.py` is 100755), and anyone re-checks it with `git rev-parse HEAD:plugins/<name>`. Before the commit the publisher reads it with `git write-tree --prefix=plugins/<name>/`; on a scratch copy of steward-delegation both commands gave the same id (checked 2026-10-25). plainlanguage's `source` is the Forgejo URL, which is on the tailnet; public readers cannot open it, which is acceptable for a provenance record.

## Shipped set

- Steward plugins: the tracked files of `plugins/<name>/` at the tag, minus `tests/`, taken with `git archive <tag> plugins/<name>` so caches never ship (designer's call: tests are 30 of delegation's 71 files and nothing at runtime reads them). Result at 050887f: delegation 41 files, prose-gate 10, orchestration 6. READMEs ship.
- Checked: a grep of `hooks/`, `pi/`, `codex/`, `copilot/`, `skills/`, `agents/`, `data/` in all three plugins finds no runtime read of `tests/`. The hits are prose: `skills/delegating/routing.md:74` names a test file; `hooks/delegation_hook.py:89` `STEWARD_DELEGATION_ROOT` is test-only and falls back to the script's own folder; comments at `pi/extensions/steward-delegation/index.ts:374-384`.
- steward tests/test_layout.py:197-256 already runs every hook from a lone copy of each folder; build step 15 proves the shipped set live.
- plainlanguage: see "Delivering plainlanguage".

## Release pipeline (product side)

| Part | steward | common-skills | utils (stackwell) | etch |
|-|-|-|-|-|
| Workflow | `.github/workflows/release-marketplace.yml`, GitHub Actions, `on: push: tags: ["steward-delegation--v*", "steward-prose-gate--v*", "steward-orchestration--v*"]` | `.forgejo/workflows/release-marketplace.yml`, Forgejo Actions, `on: push: tags: ["plainlanguage--v*"]`, `uses: https://code.forgejo.org/actions/checkout@v4`, `runs-on: ubuntu-latest` | `.forgejo/workflows/release-marketplace.yml`, Forgejo Actions, `on: push: tags: ["stackwell--v*"]` | `.forgejo/workflows/release-marketplace.yml`, Forgejo Actions, `on: push: tags: ["etch--v*"]` |
| Assembly | `scripts/release_marketplace.sh` | `scripts/release_marketplace.sh` | `scripts/release_marketplace.sh` (utils' own; copies `stackwell/mod/` as is) | `scripts/release_marketplace.sh` (etch's own; `git archive` of an explicit allowlist, see "Etch (fourth product)") |
| Publisher | `scripts/publish_marketplace.py` (canonical copy) | the same file, copied byte for byte | the same file, copied byte for byte | the same file, copied byte for byte (sha256 `32efdc0a4b5e54665a35baa8530a0da795fdac05926612bf9666493b5b00c806`) |
| Secret | Actions secret `MARKETPLACE_TOKEN` | Forgejo Actions secret `MARKETPLACE_TOKEN` | Forgejo Actions secret `MARKETPLACE_TOKEN` in `stackhouse/utils` (its own token, see "Stackwell (third product)") | Forgejo Actions secret `MARKETPLACE_TOKEN` in `stackhouse/etch` (its own token, see "Etch (fourth product)") |

Designer's call: one publisher shared by copy, plus a short assembly script per product. The marketplace edits must be the same in both products or they clobber each other; only the assembly differs. The publisher writes its own sha256 into each commit body, so a drifted copy shows in marketplace history.

Steps for tag `T` = `<plugin>--v<version>`:
1. Check `T`: the name is one of this repo's plugins and the version is `MAJOR.MINOR.PATCH`; the tag's commit is on origin/main (AGENTS.md "Deploy from main only"); every manifest the plugin has (`.claude-plugin`, `.codex-plugin`, `.github/plugin`) carries `"version"` equal to `<version>`. Any mismatch fails the run.
2. Steward only: run the suite at the tag with `PI_SUBAGENTS_DIR=/nonexistent npm test`, which skips the two pi-subagents version tests (plugin-split.md:537).
3. Assemble the plugin folder in a temp dir (steward: `git archive` minus `tests/`; plainlanguage: below).
4. pi lists: steward takes the entries under `./plugins/<name>/` from its root `package.json` `pi` field, its only pi declaration (plugin-split.md:235-245); common-skills passes `skills: ["skills"]`.
5. Publisher: shallow-clone marketplace main; replace `plugins/<name>/`; read-modify-write only this plugin's entry in the two catalogs, the lock and the `package.json` pi lists; run the validator on the whole tree; commit `release: <plugin> <version>` with body lines `source:`, `tag:`, `commit:`, `publisher: <sha256>` and no other trailers; push.
6. Push: plain `git push origin HEAD:main`. If main moved (the other product released meanwhile), discard the clone and redo step 5 from a fresh clone, at most 3 times, then fail. Never force-push. Designer's call: a fresh-clone retry handles three tags pushed together and a race between the two products, keeps every product's entries, and needs no concurrency feature of either CI (how GitHub concurrency groups treat pending runs was not checked).

Rules for the shared files:
- The publisher refuses to replace a lock entry whose `source` is not its own repo URL, so neither product can overwrite the other's plugins.
- JSON is written as `json.dumps(indent=2)` plus a newline, entries sorted by name, the format the skeleton starts with, so other entries' bytes never change.
- The commit author is set as plain values in the workflow file (operator decided): the operator's git identity, name `Tej`, email `46010260+TejGandham@users.noreply.github.com`, as `git config user.name` and `user.email` print them in the steward checkout. The token goes in an HTTP auth header from the secret, never in the remote URL or the log.

Dry run: `scripts/release_marketplace.sh <tag> --dry-run [--marketplace <url>]` runs steps 1-5 for a local tag, stops after the commit, prints the temp clone path and `git show --stat HEAD`, and pushes nothing. The default marketplace URL is the GitHub repo, cloned read-only; tests pass a `file://` bare repo.

Failures: a failed run leaves the marketplace unchanged; fix the cause and re-run the job from the Actions page. Re-pushing an existing tag starts nothing, and no tag is moved or force-pushed without the operator's say. A bad release is fixed by a new patch tag. GitHub runs the workflow file of the commit the tag points at, so a tag on a commit without the workflow starts nothing; that is why the three `--v0.15.0` tags never released. Forgejo is expected to do the same; step 14 is the first proof.

### Validator (in the publisher, before the commit)

| Check | Catches |
|-|-|
| Folders under `plugins/` and lock keys match one to one; `git write-tree --prefix=plugins/<name>/` equals the lock `tree` for every plugin | hand edits under `plugins/`, a bad copy, a lost entry |
| Every manifest in a folder has `name` equal to the folder and `version` equal to the lock | wrong folder, half-bumped version |
| Claude catalog: one entry per plugin, fields as in the table, no `version` | catalog drift, a clobbered entry |
| Codex catalog: entries for exactly the plugins with `.codex-plugin/plugin.json`, fields as in the table | the same |
| `package.json` `pi` equals the lock's pi lists and every path exists | missing or stale pi paths |
| `claude plugin validate .` when `claude` is on PATH | schema errors; runs in the operator's dry runs, skipped with a printed note on runners |

## Stackwell (third product)

(operator decided) Status 2026-11-26: the pipeline is on utils branch `stackwell-release-pipeline`; the first release is pending.

- Product: `stackwell`, a Claude Code mod (hooks module plugin): `.claude-plugin/plugin.json`, `hooks/hooks.json`, `hooks/register.tsx`. Mods run only in Claude Code, so it has no `.codex-plugin`, no `.github/plugin` and no pi resources, and the catalog and lock entries carry none.
- Product repo: Forgejo `stackhouse/utils`, folder `stackwell/mod/`. Workflow `.forgejo/workflows/release-marketplace.yml`, on tags `stackwell--v*`. Assembly `scripts/release_marketplace.sh` is utils' own. Publisher `scripts/publish_marketplace.py` is copied byte for byte, the same rule as the other two products.
- Assembly: copies `stackwell/mod/` as is. No compile, bundle or minify step. It excludes `.git` and the engine-generated `.claude-plugin/types/`.
- Recorded `source`: the neutral `https://engen.tech`, not the internal Forgejo URL (operator decided 2026-11-26), so no internal hostname reaches the lock or the release commits.
- Licence: the stackwell plugin is MIT (`LICENSE` in the plugin folder, `license` in its `plugin.json`). The root `package.json` `"UNLICENSED"` is the pi package's own field and does not apply to it. This is an exception to "License" below.
- Secret: utils has its own repo secret `MARKETPLACE_TOKEN`, a separate fine-grained PAT named `stackwell-marketplace-release`: resource owner Engen-Tech, repository `plugin-marketplace` only, Contents read and write.

## Etch (fourth product)

(operator decided) Status 2026-12-04: etch 0.3.1 released via Forgejo run #1, marketplace commit e4cf59d. 0.3.2 is built on etch main 8affd78 and dry-run; tag `etch--v0.3.2` awaits the operator's push.

- Product: `etch`, an MCP server plus one skill (`skills/etch/`). The plugin root is the repo root, as for hatch and unlike stackwell's subfolder.
- Harnesses (0.3.2):
  - Claude Code: `.claude-plugin/plugin.json` registers the MCP server as `uvx --from ${CLAUDE_PLUGIN_ROOT} etch`; it needs uv on PATH and `GOOGLE_API_KEY`.
  - Copilot 1.0.106-9 (live test 2026-12-04): loads etch from `.claude-plugin/plugin.json`, expands `${CLAUDE_PLUGIN_ROOT}` in `mcpServers` and passes `GOOGLE_API_KEY`. No `.github/plugin` needed.
  - Codex (operator decided: the server comes from the plugin): `.codex-plugin/plugin.json` has `"mcpServers": "./.codex-mcp.json"`. Codex 0.173.0 does not expand `${PLUGIN_ROOT}` or `${CLAUDE_PLUGIN_ROOT}` in plugin MCP args and sets no root variable (live test 2026-12-04). So the file launches `uvx --from git+https://github.com/TejGandham/etch@<ref> etch` with `env_vars` [GOOGLE_API_KEY, MAI_TRANSPORT, MAI_API_KEY, MAI_ENDPOINT, MAI_DEPLOYMENT, OPENROUTER_API_KEY, OPENROUTER_URL, MAI_OPENROUTER_MODEL], because Codex strips other env vars. The file name is not `.mcp.json` because Claude Code and Copilot auto-read a root `.mcp.json` and would start a second server. In the repo the ref is `etch--v<version>` (validator lockstep). The release assembly rewrites it to the tag's 40-hex commit, the same commit the lock records, so a moved tag cannot change what Codex runs (security review, accepted). A relative `--from .` with `cwd: "."` worked but was rejected (designer's call): it relies on undocumented resolution of "." and would run the project's package with the keys if that changed. Codex runs the server with cwd CODEX_HOME, so the skill always passes `output_dir`.
  - pi: the lock's `pi` is `{"skills": ["skills"]}`, so `package.json` lists `./plugins/etch/skills`. A pi package cannot declare MCP servers in this design. The user adds to `~/.pi/agent/mcp.json`: `"etch": {"command": "uvx", "args": ["--from", "~/.pi/agent/git/github.com/Engen-Tech/plugin-marketplace/plugins/etch", "etch"], "env": {"GOOGLE_API_KEY": "${GOOGLE_API_KEY}"}}`. It runs pi's own clone, so `pi update` moves it with each release. The shipped `docs/how-to/pi.md` says this.
- Product repo: Forgejo `stackhouse/etch`, public GitHub mirror `TejGandham/etch`. Workflow `.forgejo/workflows/release-marketplace.yml`, on tags `etch--v*`. Assembly `scripts/release_marketplace.sh` is etch's own. Publisher `scripts/publish_marketplace.py` is copied byte for byte (sha256 `32efdc0a4b5e54665a35baa8530a0da795fdac05926612bf9666493b5b00c806`).
- Step 1 of the workflow also checks `pyproject.toml` `[project] version` against the tag, because uvx builds the package from it.
- Shipped set: an explicit allowlist taken with `git archive`: `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, `skills/`, `etch.py`, `pyproject.toml`, `README.md` (the pyproject `readme` field needs it for the uvx build), `install.md`, `how-it-works.md`, `.env.example`, `.codex-mcp.json`, `docs/how-to/claude-code.md`, `docs/how-to/codex.md`, `docs/how-to/pi.md`.
- Not shipped: `.karta/`, `web/`, `tests/`, `scripts/`, `images/` (14 MB). README image links do not resolve inside the marketplace copy (operator accepted).
- Own distribution retired in 0.3.2 (operator decided): etch's `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json` and the `plugins/etch/` Codex mirror are deleted. The only install path is `etch@engen-tech`. The repo-local `.agents/skills/` mirror stays for running Codex inside an etch checkout.
- Recorded `source`: `https://github.com/TejGandham/etch`, the public mirror the manifests already name, so no internal hostname reaches the lock (same intent as stackwell's neutral source).
- Licence: the etch manifests say `UNLICENSED`, consistent with "License" below.
- Secret: `stackhouse/etch` has its own Forgejo Actions secret `MARKETPLACE_TOKEN`, a separate fine-grained PAT named `etch-marketplace-release`: resource owner Engen-Tech, repository `plugin-marketplace` only, Contents read and write.
- Migration: anyone who installed etch from its retired catalogs (`etch@etch`) must uninstall it before installing `etch@engen-tech`; both would load and collide (FINDINGS.md:43).

## Delivering plainlanguage

(operator decided) plainlanguage stays canonical in common-skills (`plainlanguage/`: `SKILL.md`, `de-llm.md`, `ste100.md`), ships as its own plugin through its own Forgejo pipeline, tag `plainlanguage--v<version>` starting at `plainlanguage--v1.0.0`, and is not bundled into any steward plugin. Where its manifests live:

| Option | Version lives in | Downside |
|-|-|-|
| (a) manifests inside `plainlanguage/` | `plainlanguage/.claude-plugin/plugin.json` and two more | the deploy copies `plainlanguage/` whole (AGENTS.md "Deploying skills from common-skills"), so every deployed copy gains three manifest folders no harness's skill loader was tested with |
| (b) the pipeline generates manifests from a descriptor | a descriptor JSON | the manifests users get appear only in the marketplace commit, never as files in common-skills |
| (c) manifests in a sibling folder `plainlanguage-plugin/` | its three manifests | two folders for one plugin |

Pick (c) (operator decided): the manifests are plain files in common-skills where the operator edits them, and the deployed skill folder stays byte-identical to today.

- `plainlanguage-plugin/.claude-plugin/plugin.json`: `name` `plainlanguage`, `version`, `description`, `author`, `license`, `"skills": "./skills/"` (shape of common-skills exa-rest/.claude-plugin/plugin.json).
- `plainlanguage-plugin/.codex-plugin/plugin.json`: the same plus `interface` with `category` `Productivity` (shape of common-skills exa-rest/.codex-plugin/plugin.json).
- `plainlanguage-plugin/.github/plugin/plugin.json`: `name`, `version`, `description`, `"skills": ["skills/"]` (shape of steward plugins/steward-delegation/.github/plugin/plugin.json:16-18).
- Assembly: copy `plainlanguage-plugin/` to the plugin root and every tracked file of `plainlanguage/` (today the three) to `skills/plainlanguage/`, keeping them siblings as `SKILL.md` links them (SKILL.md:82, :219, :232). Result: 6 files.
- Version: one value in the three wrap manifests; step 1 checks it against the tag.
- Trigger: the operator pushes `plainlanguage--v1.0.0` to Forgejo.
- Lock: Forgejo URL, tag, commit, tree, `pi: {"skills": ["skills"]}`; `package.json` gains `./plugins/plainlanguage/skills`.
- Preload: steward-delegation's writer lists `skills: [plainlanguage]` on Claude Code (steward plugins/steward-delegation/agents/writer-sonnet-medium.md:6) and `skills: plainlanguage` on pi (pi/agents/writer.md:12). A skill folder `skills/plainlanguage/` whose SKILL.md says `name: plainlanguage` keeps both: Claude Code preloads a plugin-installed plainlanguage under the bare name (plugin-split.md:531), and pi matches by skill name. The Copilot and Codex agents preload nothing.
- This design changes nothing in common-skills now; the edits are build step 12.

## Marketplace README

Install lines per harness; install only the plugins in your set.

```
# Claude Code (each CLAUDE_CONFIG_DIR profile)
claude plugin marketplace add https://github.com/Engen-Tech/plugin-marketplace.git
claude plugin install plainlanguage@engen-tech --scope user
claude plugin install steward-prose-gate@engen-tech --scope user
claude plugin install steward-delegation@engen-tech --scope user
claude plugin install steward-orchestration@engen-tech --scope user
# GitHub Copilot (close running sessions first, steward README.md:60)
copilot plugin marketplace add Engen-Tech/plugin-marketplace
copilot plugin install plainlanguage@engen-tech
copilot plugin install steward-prose-gate@engen-tech
copilot plugin install steward-delegation@engen-tech
# Codex (then trust each plugin's hooks once with /hooks)
codex plugin marketplace add Engen-Tech/plugin-marketplace
codex plugin add plainlanguage@engen-tech
codex plugin add steward-prose-gate@engen-tech
codex plugin add steward-delegation@engen-tech
# pi
pi install npm:pi-subagents
pi install git:github.com/Engen-Tech/plugin-marketplace
```

- Claude Code uses the HTTPS URL, the form checked in plugin-split.md:538-542 (an SSH clone broke `plugin update` with the `github` shape). Copilot and Codex use the shorthand checked in plugin-split.md:538 and :543.
- Codex: in `codex exec`, hooks of an untrusted plugin are skipped silently (steward README.md:72).
- pi filters: the extension filters of steward README.md:85-111 work unchanged with `"source": "git:github.com/Engen-Tech/plugin-marketplace"`, since the paths are the same. `"skills": []` now also drops plainlanguage. The filter string that drops only plainlanguage is settled in build step 15.
- steward-orchestration is Claude Code only; Copilot lists it, but do not install it there.

| You want | Install |
|-|-|
| Plain prose | plainlanguage, steward-prose-gate |
| Delegation | plainlanguage, steward-delegation; add steward-prose-gate to enforce the prose half of the edict |
| Orchestration (Claude Code) | all four |

Soft dependencies: steward-delegation's edict and the prose-gate block messages name the plainlanguage skill, and both work without it (plugins/steward-delegation/skills/delegating/SKILL.md:12 fallback; plugins/steward-prose-gate/README.md:8). steward-orchestration says once when steward-delegation is missing (steward README.md:37).

## Migration for existing steward users

| From | Do |
|-|-|
| Claude Code `steward@steward` 0.14.2 | `claude plugin uninstall steward@steward`; `claude plugin marketplace remove steward`; add this marketplace by its HTTPS URL (`claude plugin marketplace add https://github.com/Engen-Tech/plugin-marketplace.git`); install your set; move the gate and prose-patterns files (plugin-split.md:507); profiles that share a symlinked `plugins` folder share installs, so enable the ids in each profile's settings.json |
| Copilot `steward@steward` 0.14.2, or a direct `TejGandham/steward` install at 0.13.0 | close sessions; `copilot plugin uninstall steward`; remove the `steward` marketplace; add this one; install; fix the link and `steward:<role>` keys (plugin-split.md:514-515) |
| Codex `steward@steward-codex` 0.14.2 | remove it and the `steward-codex` marketplace; add this one; `codex plugin add` your set; trust the new keys `steward-delegation@engen-tech:codex/hooks.json:session_start:0:0`, `steward-prose-gate@engen-tech:codex/hooks.json:pre_tool_use:0:0` and `:stop:0:0`; delete the `steward@steward-codex:*` entries; re-trust with `/hooks` after every plugin update |
| pi `git:github.com/tejgandham/steward`, pinned or not | close running pi sessions; `pi remove` that entry; `pi install git:github.com/Engen-Tech/plugin-marketplace`; move config (plugin-split.md:524-525) |
| `<x>@steward` 0.15.0 from steward main | uninstall it before installing `<x>@engen-tech`; both would load (FINDINGS.md:43) |

Users who do nothing stay on 0.14.2 through the catalog pin (steward tests/test_catalogs.py:26-39). Once `plainlanguage@engen-tech` is installed, the operator may delete the hand-deployed copies in `~/.claude/skills/` and `~/.agents/skills/` by hand (operator decided).

## Steward repo changes

- Catalogs: remove the three entries (`.claude-plugin/marketplace.json:17-31`, `.agents/plugins/marketplace.json:20-43`); replace `tests/test_catalogs.py:42-72`, which requires them, with a test that `steward` is the only entry (operator decided).
- READMEs point here: root README.md:39-115; plugins/steward-delegation/README.md:36-64, :85; plugins/steward-prose-gate/README.md:21-45; plugins/steward-orchestration/README.md:17-18. The plugin READMEs ship in the copies, so this lands before the 1.0.0 tags (designer's call).
- Version 1.0.0 for all three plugins (operator decided): the seven manifests and `plugins/steward-delegation/tests/test_delegation_manifests.py:11`, `plugins/steward-prose-gate/tests/test_prose_gate_manifests.py:11`, `plugins/steward-orchestration/tests/test_orchestration_content.py:39`. Root `package.json` stays 0.15.0 (designer's call: dev only, not a release number, plugin-split.md:217).
- The three `--v0.15.0` tags stay as history and are never released here (operator decided). The first release is a version-bump commit on steward main after the workflow lands, then three new 1.0.0 tags.

## Build plan

Each step is one commit or one named operator act, re-runnable from its done-check if quota runs out. Marks: **[outside]** writes outside this repo; **[push]** pushes; **[operator]** the operator does it by hand. Branches merge with `--no-ff`; nothing is rebased.

| # | Step | Where | Done-check |
|-|-|-|-|
| 1 | Skeleton: two catalogs with `plugins: []`, `package.json` static fields and empty pi lists, `plugins.lock.json` `{}`, README stub, LICENSE | this repo | each file parses; `claude plugin validate .` output recorded |
| 2 | `scripts/publish_marketplace.py` and `tests/test_publish_marketplace.py` | steward branch [outside] | suite passes; against a temp `file://` bare marketplace: an upsert leaves other entries byte-identical; each validator row rejects its drift case; a foreign `source` is refused; a dry run pushes nothing; a rejected push re-clones, keeps the other product's entry, then pushes |
| 3 | `scripts/release_marketplace.sh` and the workflow | steward branch [outside] | `release_marketplace.sh steward-prose-gate--v0.15.0 --dry-run --marketplace file://<skeleton>` builds one commit with 10 files under `plugins/steward-prose-gate/` and no `tests/` (a test, never pushed); a tag whose version differs from the manifests fails |
| 4 | Re-point READMEs and catalogs; rewrite `tests/test_catalogs.py` | steward branch [outside] | suite; no install line for `@steward` or `@steward-codex` is left outside migration text |
| 5 | Bump the three plugins to 1.0.0 | steward branch [outside] | suite; `grep -rn '"version": "0.15.0"' plugins/` is empty |
| 6 | Create `Engen-Tech/plugin-marketplace`, public; push the skeleton and this doc | GitHub [operator] [push] | `gh repo view Engen-Tech/plugin-marketplace --json visibility` says PUBLIC; remote main equals local |
| 7 | Steward token: fine-grained PAT, resource owner Engen-Tech, repository access only `plugin-marketplace`, repository permission Contents read and write (Metadata read is added by GitHub), nothing else; save as Actions secret `MARKETPLACE_TOKEN` in `TejGandham/steward`. Confirm the org allows fine-grained PATs; note the expiry date. Created 2026-10-25 as `steward-marketplace-release`, resource owner Engen-Tech, repository plugin-marketplace only, Contents read and write plus Metadata read, NO EXPIRATION (operator decided: GitHub's dated maximum is one year; revoke it by hand at github.com/settings/personal-access-tokens if it leaks or is no longer needed). | GitHub [operator] | `gh secret list -R TejGandham/steward` lists `MARKETPLACE_TOKEN` |
| 8 | Merge the steward branch to main; push main | steward [outside] [push, operator authorizes] | origin/main holds the workflow and the 1.0.0 manifests |
| 9 | Create the three 1.0.0 annotated tags locally on the step 8 merge; dry-run each against the GitHub marketplace | steward checkout, local | each dry run prints one commit with 41, 10 or 6 plugin files, its lock entry and catalog entries; `claude plugin validate .` passes in the temp clone |
| 10 | Push the tags one at a time, each after the previous run is green | steward [operator] [push, starts CD] | three marketplace commits `release: <plugin> 1.0.0`; for each, `git rev-parse HEAD:plugins/<name>` equals the lock `tree` |
| 11 | Live checks of the three steward plugins (below), before plainlanguage changes anything | scratch homes only | Claude Code, Codex and pi rows of step 15 pass for the steward plugins |
| 12 | common-skills: `plainlanguage-plugin/` at 1.0.0, both scripts (publisher copied from steward), the Forgejo workflow; merge to main, push | common-skills [outside] [push, operator authorizes] | a dry run of a local `plainlanguage--v1.0.0` builds `plugins/plainlanguage/` with 6 files; both publisher copies have one sha256; `git diff --stat <main before step 12> -- plainlanguage/` is empty |
| 13 | Second token as in step 7; save as Forgejo Actions secret `MARKETPLACE_TOKEN` in `stackhouse/common-skills`. Same shape; expiration as for row 7 unless the operator says otherwise. | Forgejo [operator] | the secret is listed in the repo's Actions settings |
| 14 | Push `plainlanguage--v1.0.0` to Forgejo | common-skills [operator] [push, starts CD] | marketplace commit `release: plainlanguage 1.0.0`; its diff leaves the steward entries unchanged |
| 15 | Live checks of all four plugins from the GitHub marketplace, in scratch homes | scratch homes only | Claude Code: four installs, prose-gate block, PR-gate deny, delegation-gate deny, edict once, writer preloads plainlanguage. Copilot: installs, debug log loads the plugins; the three gate checks after the quota reset (about 2026-10-31, plugin-split.md:533). Codex: installs, `/hooks` trust, prose-gate block, PR-gate deny, edict once, plainlanguage listed. pi: install, seven `steward.*` agents, both gates, the prose-gate-only filter, plainlanguage present, the plainlanguage-only filter string. A result paragraph is added here |
| 16 | Full marketplace README | this repo [push, operator authorizes] | every command in it ran in step 15 |
| 17 | Steward step 23 on the operator's machine, re-pointed: marketplace `engen-tech`, ids `<x>@engen-tech`, the Codex trust keys above, pi entry `git:github.com/Engen-Tech/plugin-marketplace` | operator's machine [operator] | each harness starts a session with one edict and no duplicate gates |

Step 1 result (2026-10-25): the four JSON files parse. `claude plugin validate .` with Claude Code 2.1.310 printed `Validation passed with warnings` and one warning, `plugins: Marketplace has no plugins defined`, exit 0. The first release clears that warning.

Order notes: steps 2-5 sit on one steward branch and can run in any order. Steps 6 and 7 come before step 8 so the steward README never points at a missing repo for long. Step 11 proves the steward releases before a second product writes to the shared files.

## License

(operator decided) This repo carries the Engen license as `LICENSE`, taken from hatch `LICENSE` (git blob `051e6e0b78a9cbb0c77a8962288690bb28676540`) plus one paragraph saying a paid license agreement with the Owner overrides it (operator decided 2026-10-25). Manifest `license` values are `"UNLICENSED"`, as hatch .claude-plugin/plugin.json:12 has it; the skeleton `package.json` uses the same value. The steward manifests still say MIT; changing them is part of build steps 4 and 5. The plainlanguage manifests (step 12) use `"UNLICENSED"` from the start.

## Results (2026-10-25)

- Step 10: the three steward releases ran green, one tag at a time: GitHub Actions run ids 40248859540, 40248940233 and 40249036702, each ending in a `release: <plugin> 1.0.0` commit here.
- Step 11: from this marketplace, every gate check passes on Claude Code, Codex and pi. Copilot is checked for install and load only: its model quota is exhausted until about 2026-10-31, so the three gate checks wait for the reset.
- Step 14: plainlanguage 1.0.0 released through Forgejo Actions run #1, marketplace commit 945bae1. This settles the old open question: the Forgejo runner has python3 and can push to github.com.
- Step 15: plainlanguage installs on all four harnesses. On Claude Code the steward-delegation writer preloads the full text of the skill. On pi (pi-subagents 0.31.0 and later) a preloaded skill arrives only as its name, description and path, and the subagent reads the file, so the check's "without reading" wording does not apply to pi. The pi filter strings, both checked live:
  - prose gate only: `{"source": "git:github.com/Engen-Tech/plugin-marketplace", "extensions": ["plugins/steward-prose-gate/pi/extensions/steward-prose-gate/index.ts"], "skills": []}`
  - everything but plainlanguage: `{"source": "git:github.com/Engen-Tech/plugin-marketplace", "skills": ["plugins/steward-delegation/pi/skills/**"]}` (the `/**` is required)

  pi keeps the first skill with a given name and reads `~/.agents/skills` before packages, so a hand-deployed plainlanguage there hides the marketplace copy without a warning. Delete the old copy to use the plugin.
- Branding (operator decided): brand name "Engen Inc.", site https://engen.tech, tagline "Software Design for the Next Generation", accent #B7364A. The logo comes from the engen-website `favicon.svg`; the operator approved the design canvas. The banner, social preview and logo live in `assets/`. The static catalog fields now read: Claude catalog `owner` `{"name": "Engen Inc.", "url": "https://engen.tech"}` and a `description` that opens with the tagline; Codex `interface.displayName` `Engen Inc.`; `package.json` `author` `Engen Inc.` and `homepage` `https://engen.tech`. The catalog `name` stays `engen-tech`. The publisher rewrites only the catalogs' `plugins` lists and the `package.json` `pi` field, so these fields survive every release.

## Results (2026-10-26): step 17 on the operator's machine

- Versions: Claude Code 2.1.311, Codex 0.164.0, pi 1.4.0, Copilot CLI 1.0.99-2.
- Status: step 17 is done for Claude Code (two `CLAUDE_CONFIG_DIR` profiles), Copilot, Codex and pi, all at 1.0.1 of steward-delegation, steward-prose-gate and (Claude Code only) steward-orchestration. `plainlanguage@engen-tech` is NOT installed here (operator decided 2026-10-26 to table it); the hand-deployed copies in `~/.claude/skills/plainlanguage` and `~/.agents/skills/plainlanguage` stay. Every harness starts a session with one edict and no duplicate gates.
- Claude Code: `claude plugin marketplace add` with the GitHub short form `Engen-Tech/plugin-marketplace` added the marketplace, but a later `claude plugin marketplace update` failed because it fetched over SSH. Use the HTTPS form `https://github.com/Engen-Tech/plugin-marketplace.git`. A profile whose `plugins` folder is a symlink to `~/.claude/plugins` shares `installed_plugins.json`, `known_marketplaces.json` and the cache with the default profile; only `settings.json` `enabledPlugins` is per profile. Install once, then enable the three ids in each profile's settings.json. Uninstalling `steward@steward` in one profile uninstalls it for both. Live check in both profiles: edict once, second direct Write denied with the steward-delegation gate message. Files moved: `~/.claude/steward/gate` to `~/.claude/steward-delegation/gate`; `~/.claude/steward/prose-patterns` to `~/.claude/steward-prose-gate/prose-patterns` (the Copilot, pi and second-profile `steward-prose-gate/prose-patterns` are symlinks to it). `~/.claude/orchestration/edict.md` was written with the sauron text from steward `v0.14.2:skills/orchestrating/SKILL.md` line 21. The `~/AGENTS.md` steward section was rewritten for the three @engen-tech plugins.
- Copilot: both plugins at 1.0.1 under `~/.copilot/installed-plugins/engen-tech/`; `~/.copilot/steward/` removed. The three gate checks still wait for the quota reset (about 2026-10-31), as in step 15.
- Codex: both plugins at 1.0.1. The old `steward-codex` marketplace, plugin entry and `steward@steward-codex:*` trust tables are removed from `~/.codex/config.toml`. Agents reinstalled with `plugins/steward-delegation/codex/install_agents.py` (7 agents). Trust is tied to plugin contents: after any plugin update, that plugin's hooks show "Failed" with "plugin contents changed; hook approval required" and do not run until re-trusted with `/hooks`. This also hit an unrelated plugin (hatch 2.41.0) in the same session. `codex app-server` hook/completed notifications show each hook's status; that is how the failing hooks were identified.
- pi: close every pi session first (the swap removes the old package folder from under a running session). Run `pi remove git:github.com/tejgandham/steward`, then `pi install git:github.com/Engen-Tech/plugin-marketplace`, then replace the string entry with the everything-but-plainlanguage filter object from step 15. The `subagents.agentOverrides` keys `steward.*` stay valid unchanged. Config moved from `~/.pi/agent/steward/` (gate, model-plan.json and its .bak files) to `~/.pi/agent/steward-delegation/`; `~/.pi/agent/steward-prose-gate/prose-patterns` links to the Claude file. Stats history kept by concatenating `~/.local/state/steward/pi-delegations.jsonl` (46 lines) and the new `~/.local/state/steward-delegation/pi-delegations.jsonl` (28 lines) into the new path (74 lines). Live check: edict once, seven `steward.*` agents, plainlanguage read from `~/.agents/skills/plainlanguage`, second direct write denied with the message naming `~/.pi/agent/steward-delegation/gate`. Run the delegation-gate check outside /tmp: the gate allowlists `/tmp/**`, so a check there lets every write through and proves nothing.
- Cleanup: `~/.claude/steward`, `~/.copilot/steward`, `~/.pi/agent/steward` and the old Claude cache `~/.claude/plugins/cache/steward` (versions 0.11.1 to 0.14.2) were removed after a check that no link pointed into them. A pre-change backup of every touched config file is kept outside the repos.
- Later the same day: steward-delegation's pi-subagents mirror moved to 0.83.0 (the installed version) and shipped as steward-delegation 1.0.2 (release commit fa8d4c9). `plainlanguage@engen-tech` 1.0.1 is now installed on Claude Code (both profiles) and Copilot; the `~/.claude/skills/plainlanguage` hand copy is removed, and `~/.agents/skills/plainlanguage` is redeployed from common-skills main for pi, Codex and opencode, so pi keeps its filter.
- Still open: Copilot gate checks after the quota reset.

## Open questions

- Resolved 2026-10-25: Forgejo ran the tag-triggered workflow for common-skills and pushed to github.com from its runner (step 14 above).
- Resolved 2026-10-25: the license is the Engen license with the paid-agreement paragraph (see "License").
