---
name: vue-stack-pack
description: Rules for Vue components and composables. Use when writing, editing or reviewing .vue files, or JavaScript or TypeScript that imports vue.
---
## Applies when
The work adds or changes `.vue` files, or code that uses Vue. Vue supports the Options API and the Composition API, with or without a build step. All of them are fine: follow the style that the project already uses. On Vue 2 (see `package.json`), use the Vue 2 names of the lifecycle hooks; `<script setup>` needs 2.7 or later.

## Do
- Use `ref`, `reactive` and `computed` for state, and `watch` or `watchEffect` for side effects.
- Move reusable stateful logic into composables (`useXxx`), one concern each.
- Scope component styles with `<style scoped>` or CSS modules.

## Don't
- Don't use `this` in `<script setup>`.
- Don't put heavy logic in a template; use a `computed` or a method.
- Don't change the DOM by hand (`document.querySelector`, `innerHTML`) when a binding or directive does it.

## Patterns
- Container components own data and effects. Presentational components take props and emit events.
- Keep a component's test next to the component.

## Review checklist
- [ ] vue.1 — New components use `<script setup>` in a project that compiles `.vue` files and uses the Composition API. Other projects are `n/a`.
- [ ] vue.2 — In TypeScript, changed `defineProps` and `defineEmits` calls are typed. JavaScript is `n/a`.
- [ ] vue.3 — In TypeScript, no changed component or composable signature uses `any`. JavaScript is `n/a`.
- [ ] vue.4 — Every changed `v-for` has a stable `:key`.
- [ ] vue.5 — No changed code mutates a prop. State changes go through an emit, `v-model` or a local `ref`.
- [ ] vue.6 — Every added listener or timer is removed on unmount (`onUnmounted`, or `beforeUnmount` or `unmounted` in the Options API).
- [ ] vue.7 — Every new watcher created outside component setup (module level, a detached scope, an async callback) is stopped, through its handle or its scope. Watchers created synchronously in setup or the `watch` option stop on their own.
- [ ] vue.8 — `v-html` gets only content that was sanitized in the same path, for example with DOMPurify.
- [ ] vue.9 — No new date, time, color or range picker dependency where a native `<input>` type covers the need.
