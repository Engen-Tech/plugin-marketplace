---
name: angular-stack-pack
description: Rules for Angular components, directives, pipes, services and templates. Use when writing, editing or reviewing TypeScript or HTML templates in a project that uses @angular/core.
---
## Applies when
The work changes components, directives, pipes, services or templates in an Angular project. A rule that names a version applies by the major version of `@angular/core`, read from the lockfile when `package.json` allows more than one major. Where the framework default already gives the behavior a rule asks for, the default meets the rule. An older project is judged by the rules for its version, not for being on it.

## Do
- Use standalone components, directives and pipes (v14 and later). From v19 standalone is the default, so leave out `standalone: true`.
- Use signals (`signal`, `computed`, `effect`; v16 and later) for local component state.
- Use the `inject()` function instead of constructor injection.
- Use typed reactive forms (`FormGroup` and `FormControl` with explicit types) for non-trivial forms.
- Prefer the `async` pipe to a manual subscription.
- Lazy-load feature routes with `loadComponent` or `loadChildren`.

## Don't
- Don't change an `@Input()` value inside the component; treat inputs as read-only.
- Don't use `ElementRef.nativeElement` when a binding or a directive does the job.

## Patterns
- Container components own data and effects. Presentational components take inputs and emit outputs.
- Give each service one responsibility, and provide app-wide singletons with `providedIn: 'root'`.
- Keep a component's template, styles and spec next to it.

## Review checklist
- [ ] ng.1 — No changed component or service signature uses `any`.
- [ ] ng.2 — Every new component uses OnPush change detection. On v22 and later OnPush is the default, so no declaration is needed, and setting `Eager` or `Default` is a miss. Before v22, or when the version is unknown, the component sets `changeDetection: ChangeDetectionStrategy.OnPush`.
- [ ] ng.3 — Every new `.subscribe()` on an observable that stays open or emits more than once has a teardown: `takeUntilDestroyed()` (v16 and later) or an explicit unsubscribe. An observable that completes after its first value, such as an `HttpClient` request, is `n/a`.
- [ ] ng.4 — New components, directives and pipes are standalone and are not added to an NgModule's `declarations`. On v19 and later the default makes them standalone, and `standalone: false` is a miss. On v14 to v18 they set `standalone: true`. Before v14 the rule is `n/a`.
- [ ] ng.5 — No changed template expression holds business logic. Simple expressions, property reads and pipes are fine; anything more belongs in the component or a pipe.
- [ ] ng.6 — No new date, time, color or range picker dependency where a native `<input>` type covers the need.
