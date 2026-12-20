---
name: python-fastapi-stack-pack
description: Rules for FastAPI routes and Pydantic models. Use when writing, editing or reviewing Python code that imports fastapi or pydantic.
---
## Applies when
The work adds or changes Python code that imports `fastapi` or `pydantic`.

## Do
- Let FastAPI derive validation from typed route signatures.
- Use `Depends` for shared resources: database sessions, auth, settings.
- Use `async def` for a route that awaits its I/O, and plain `def` for one that calls blocking code. FastAPI runs plain `def` routes in a thread pool.
- Load configuration through `pydantic-settings` (`BaseSettings`; on Pydantic v1, `pydantic.BaseSettings`).
- Raise `HTTPException`, or use a registered exception handler, for error responses.

## Don't
- Don't return an ORM model as the response body.
- Don't switch off Pydantic validation to make a check pass.

## Patterns
- One `APIRouter` per resource, included into the app. Keep `main.py` thin.
- A service or repository layer between the routes and the data store.
- On Pydantic v2: `model_config` with `ConfigDict`, `field_validator`, `model_validator`.

## Review checklist
- [ ] fapi.1 — Every changed route that takes a request body declares it with a type, normally a Pydantic model.
- [ ] fapi.2 — Every changed route declares its response type, as a return annotation or `response_model`.
- [ ] fapi.3 — No changed `async def` route does blocking I/O (a sync database driver, `requests`, `time.sleep`).
