---
name: code-minimalism-stack-pack
description: Rules for writing the least code that works, in any language. Use for every code change, whether writing, editing, refactoring or reviewing, and before adding a dependency, an abstraction or a config option.
---
## Applies when
The work adds or changes code, in any language.

## Do
Stop at the first step that holds:
1. Nobody needs it yet: don't build it, and say so in one line.
2. The standard library does it: use that.
3. The platform does it (browser, runtime, database): use that. Read `references/platform-native.md` before you add a dependency.
4. A dependency that is already installed does it: use that.
5. One line does it: write one line.
6. Otherwise write the minimum code that works.

Delete before you add. Prefer boring code to clever code, few files to many, and the shortest diff that works.

## Don't
- Don't add a dependency for what a few lines do.
- Don't cut validation at trust boundaries, error handling that prevents data loss, security, accessibility basics, hardware calibration settings, or anything that was asked for. Aim for less code, not a weaker algorithm.

## Review checklist
- [ ] min.1 — No new third-party dependency does what the standard library or the platform already ships. A miss names the dependency and the native equivalent.
- [ ] min.2 — No new abstraction (interface, factory, wrapper that only delegates) has a single implementation or caller, unless the task asked for it.
- [ ] min.3 — Every new config key, flag or option is read somewhere in the code.
- [ ] min.4 — New non-trivial logic (a branch, loop, parser, or money or security path) comes with a runnable check: an `assert`-based self-check or a small test.
