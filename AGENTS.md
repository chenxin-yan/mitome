## Commands

Run the narrowest one that covers the change; `pnpm vp` is the workspace's Vite+.

- Check (format, lint, type-check with Effect's diagnostics): `pnpm vp run check`; fixes: `pnpm run check:fix`. A bare `vp check` misses the Effect diagnostics.
- Every package's tests, from source with nothing built: `pnpm test`; one package's: `pnpm vp run --filter @mitome/sdk test`.
- The tests of built output (tagged `dist`: declarations, launcher, scaffold, release fixtures), after the builds they need: `pnpm run test:dist`.
- One test file, from its package directory: `pnpm vp test run test/agent/agent.test.ts`; in `packages/cli`, `bun --bun vp test run <file>`.
- Build: `pnpm run build`.
- The CLI from source, with nothing built, against the development Configuration in `dev/agent` and with its state in the git-ignored `.dev-home`: `pnpm run dev:cli -- <arguments>`.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for `chenxin-yan/mitome`; external pull requests are not a triage surface. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the canonical `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix` labels. See `docs/agents/triage-labels.md`.

### Tests

Keep package tests in `test/` beside `src/`. Group by feature, not by runner. Use `*.test.ts` (or `*.test.tsx` for JSX) for executable tests and `*.test-d.ts` for compiler-only checks. Put shared helpers in `test/support/` and sample data or child programs in `test/fixtures/`.

### Domain docs

Use the single-context layout with root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.

### Packaging

New library code goes in `@mitome/sdk`: in the root entry if it passes the three tests, otherwise as a subpath. A separate package is for an outside dependency most users do not need. Read `docs/adr/0061-ship-one-package-and-gate-what-enters-its-core.md` before adding a package, a subpath or a root export.

### Lint

Satisfy a lint rule with better code, or with one `oxlint-disable-next-line <rule> -- <reason>` that names the boundary, never by writing the same thing another way (`typeof Schema.Unknown.Type` for `unknown`). Preserve known types through inference or explicit types. Decode outside values with Effect Schema where they enter. Use `unknown` only for values whose type is genuinely unknown there or when a generic contract requires it. The rules are `@cloudflare/oxlint-config`, Oxlint's correctness category, the anti-slop rules that preset lacks and this repository's own (`docs/adr/0064-build-with-vite-plus-on-pnpm-and-keep-bun-for-the-cli.md`); a rule is turned off only in `vite.config.ts`, with its reason beside it.

### Types

Mitome assumes its users write TypeScript. What a parameter's static type guarantees is not checked again at run time: no "is this a function" or "was this made by us" check, no unknown-key check on a typed options record, no schema decode of typed options, and no defensive copy or freeze of a caller's argument. Check at run time only what a type cannot express (a string pattern, a number range, duplicate names across a list) and what crosses a real boundary (a Model's reply, a Tool's result, a file, the network, a person's input, a module loaded with `import()`). Where a check exists only because a type is loose, tighten the type and delete the check. Remove a type assertion by giving the value a type that carries the fact; one that has to stay says why in a `SAFETY:` comment.

### Naming

One concept has one word, the one `GLOSSARY.md` gives it, in code, comments and tests. A function that turns a value into another form is a verb and its object (`encodeLine`, `keepMessage`, `keepResult`); one that wraps an Effect is named the way Effect names its combinators (`withoutApprover`, `owned`); a value, a schema or an error is a noun (`denial`, `MessageJson`). A helper derived from a schema (`Schema.is`, a decoder, an encoder) gets a name only when it is used more than once or is costly to build; otherwise it is written where it is used.

<!-- effect-solutions:start -->

## Effect Best Practices

**IMPORTANT:** Always consult effect-solutions before writing Effect code.

1. Run `effect-solutions list` to see available guides
2. Run `effect-solutions show <topic>...` for relevant patterns (supports multiple topics)
3. Search `~/.local/share/effect-solutions/effect` for real implementations

Topics: quick-start, project-setup, tsconfig, basics, services-and-layers, data-modeling, error-handling, config, testing, cli.

Never guess at Effect patterns - check the guide first.
<!-- effect-solutions:end -->
