---
name: python-stack-pack
description: Rules for Python code. Use when writing, editing or reviewing .py files, or adding a Python dependency.
---
## Applies when
The work adds or changes `.py` files, or a dependency in `pyproject.toml` or a requirements file.

## Do
- Put type hints on every function signature.
- Load configuration and secrets through one settings object.

## Don't
- Don't put secrets or environment-specific values in source.

## Review checklist
- [ ] py.1 — No bare `except:` in changed code.
- [ ] py.2 — No mutable default argument in changed code.
- [ ] py.3 — New config values and secrets are read through a typed settings object, such as a dataclass or `BaseSettings`. `os.environ`, `os.getenv` or another name for them at the point of use is a miss.
- [ ] py.4 — Changed public functions have type hints on every parameter and on the return value.
- [ ] py.5 — No new third-party package does what the standard library ships (`uuid`, `pathlib`, `zoneinfo`, `datetime.fromisoformat`). A miss names the standard one.
