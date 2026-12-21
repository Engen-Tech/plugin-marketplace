---
name: go-htmx-stack-pack
description: Rules for Go web apps that use htmx. Use when writing, editing or reviewing Go handlers, html/template or templ templates, or htmx settings in an app that serves htmx.
---
## Applies when
The work changes handlers, templates or htmx settings in a Go app that serves htmx. An app that serves its own copy of htmx may list no htmx dependency; look for `htmx` in its templates and static files. Settings named here are htmx 2.x keys. On another major, work out the equivalent from its docs: htmx 4 renames several keys and changes how errors are shown.

## Do
- Serve htmx from the app as a file, loaded with `<script defer>`.
- Detect htmx in one helper, `r.Header.Get("HX-Request") == "true"`, and choose full page or fragment only through it.
- Redirect through one helper: an htmx request gets `204` with `HX-Redirect`, others get `http.Redirect`. Avoid `HX-Location`: its follow-up request sends `HX-Request: true` and gets a fragment.
- Set the htmx config in a meta tag in the base layout: `historyRestoreAsHxRequest: false` (the default is true), `historyCacheSize: 0`, `disableInheritance: true`, `includeIndicatorStyles: false`, a request `timeout`, and `responseHandling` in this order: `204` no swap, `422` swap, `[45]..` swap into the body, `...` swap. htmx uses the first entry that matches, and its default drops 4xx and 5xx bodies.
- On Go 1.22 or later (`go` in `go.mod`), use the router's patterns (`GET /{$}`, method prefixes) and `http.FileServerFS` over embedded files.
- Render a template into a buffer before you write the status and body.

## Don't
- Don't answer an htmx request with a bare 3xx: htmx follows it unseen and swaps the target page into the element.
- Don't treat `r.URL` as the address the user sees during an htmx request. Use `HX-Current-URL`, then `r.URL`.

## Patterns
- One handler and URL serve the full page and the fragment, a named template in the page's template file.
- A form that fails validation gets `422` and its fragment, rendered with the errors.

## Review checklist
- [ ] htmx.1 — Every changed route that serves an htmx fragment serves the full page at the same URL when `HX-Request` is absent.
- [ ] htmx.2 — Every changed response whose body depends on `HX-Request` sets `Vary: HX-Request`.
- [ ] htmx.3 — No changed handler answers an htmx request with a bare 3xx redirect.
- [ ] htmx.4 — When the change adds or changes a branch on `HX-Request`, the base layout's htmx config sets `historyRestoreAsHxRequest: false`.
- [ ] htmx.5 — When the change adds htmx or changes its config, the config sets `responseHandling` with `422` swapped into the target and, after it, other 4xx and 5xx swapped into the body.
- [ ] htmx.6 — Every htmx `<script>` the change adds or edits loads a copy that the app serves, not a CDN.
- [ ] htmx.7 — Every htmx `<script>` the change adds or edits has `defer`.
- [ ] htmx.8 — Changed templates set each `hx-*` attribute on the element that uses it, not on a parent for it to inherit.
- [ ] htmx.9 — A changed `.templ` line with a part shown only under a condition, whose exact output matters (a test asserts it, or it is in `pre`, `code`, `title`, `textarea` or an attribute value), is built in Go as one string or written as an if/else chain of complete lines. Other lines are `n/a`: templ's added space is harmless in normal HTML flow.
