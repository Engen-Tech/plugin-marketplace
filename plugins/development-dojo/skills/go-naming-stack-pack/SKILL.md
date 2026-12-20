---
name: go-naming-stack-pack
description: Rules for names in Go code. Use when writing, editing or reviewing .go files that add or rename a package, file, type, function, method, variable or error.
---
## Applies when
The work adds or renames a package, file or identifier in Go code.

## Do
- Scale a name's length with its distance from the declaration: single letters in tight loops, descriptive names in wider scope.
- Name a one-method interface after the method plus -er (`Reader`, `Authorizer`). Use a well-known name (`String`, `Read`, `Close`) only with its well-known meaning.

## Patterns
- Copying an external system's identifiers is fine when it makes the intent clearer. Declare it at the site.

## Review checklist
- [ ] goname.1 — New identifiers are camelCase or PascalCase. Test, Benchmark and Fuzz names may have underscores after the prefix (`TestFoo_bar`).
- [ ] goname.2 — Initialisms in new identifiers keep one case (`userID`, `HTTPClient`, `parseXML`).
- [ ] goname.3 — Every new export has a user: another package or test in the change, or the library's declared contract.
- [ ] goname.4 — A `main` package exports nothing except struct fields that are read by reflection.
- [ ] goname.5 — No new identifier shadows a builtin of the `go` version in `go.mod` (`any`, `min`, `len`) or a package that the file imports.
- [ ] goname.6 — No new identifier has its type in its name, except in conversion pairs (`userID`, `userIDStr`).
- [ ] goname.7 — New package names are short lowercase words without underscores.
- [ ] goname.8 — No new package is a catch-all (`util`, `helpers`, `common`, `types`).
- [ ] goname.9 — No new package takes a name that Go (`internal`, `vendor`, `testdata`) or the standard library (`strings`, `errors`) uses.
- [ ] goname.10 — New exported names don't repeat the package name (`customer.New`, not `customer.NewCustomer`).
- [ ] goname.11 — New receivers are short abbreviations of the type, normally 1 to 3 letters, never `this`, `self` or `me`.
- [ ] goname.12 — Every method of a type uses the same receiver name.
- [ ] goname.13 — New getters have no `Get` prefix (`Owner()`).
- [ ] goname.14 — New setters have a `Set` prefix (`SetOwner()`).
- [ ] goname.15 — New filenames are lowercase, with underscores only between words or before a special suffix (`_test.go`, `_linux.go`).
- [ ] goname.16 — No new file or package folder starts with `_` or `.`, because the go tool ignores it.
- [ ] goname.17 — New sentinel errors are named `ErrFoo`.
- [ ] goname.18 — New error types are named `FooError`.
