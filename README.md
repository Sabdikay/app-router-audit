# app-router-audit

[![CI](https://github.com/MikeiasYuri/app-router-audit/actions/workflows/ci.yml/badge.svg)](https://github.com/MikeiasYuri/app-router-audit/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/app-router-audit.svg)](https://www.npmjs.com/package/app-router-audit)
[![npm downloads](https://img.shields.io/npm/dm/app-router-audit.svg)](https://www.npmjs.com/package/app-router-audit)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

Fast, zero-dependency static auditor for **Next.js App Router** projects.

Scans your source files directly (no `next build` required) to catch client/server boundary leaks, misplaced directives, invalid Server Action exports, risky `NEXT_PUBLIC_` variables, missing route boundaries, and performance pitfalls.

## Features

- **Zero runtime dependencies** — tiny install, fast `npx` startup, Node.js `>=20`.
- **Transitive client-boundary tracing** — follows local relative imports and `tsconfig.json` `paths` aliases (e.g. `@/*`) from `'use client'` entries, stops cleanly at `'use server'` RPC boundaries, and ignores `import type`.
- **CI-ready outputs** — `pretty` terminal output, structured `json`, `compact` `file:line:column` lines, and `github` Actions workflow annotations.
- **Inline suppressions & JSON config** — customize severities, disable rules, or extend server-only/client-only package lists.
- **Programmatic TypeScript API** — import `scanProject` directly in custom tooling or tests.

## Quick Start

```bash
# Run in the current Next.js project
npx app-router-audit

# Scan a specific folder and fail CI on warnings too
npx app-router-audit ./apps/web --fail-on warn

# JSON output
npx app-router-audit --format json

# One line per finding, errors only
npx app-router-audit --format compact --quiet

# GitHub Actions inline annotations
npx app-router-audit --format github --fail-on error

# Generate a starter config file
npx app-router-audit --init

# List all rules
npx app-router-audit --list-rules
```

## Rules

| Rule ID | Default | Category | Description |
|---------|---------|----------|-------------|
| `client-directive-misplaced` | `error` | `boundary` | `'use client'` or `'use server'` appears after imports/statements instead of line 1 (inline `'use server'` inside a function body is allowed). |
| `client-server-only-import` | `error` | `boundary` | `'use client'` module directly or transitively imports a server-only package (`server-only`, `next/headers`, `next/cache`, `node:fs`, `pg`, etc.) and prints the import chain. |
| `client-metadata-export` | `error` | `boundary` | `'use client'` module exports `metadata`, `generateMetadata`, `viewport`, or `generateViewport`. |
| `use-server-non-async-export` | `error` | `boundary` | `'use server'` module exports non-async runtime values (constants, sync functions, classes). `export async function`, `export const fn = async () =>`, `type`, and `interface` are allowed. |
| `env-public-secret-name` | `error` | `security` | `NEXT_PUBLIC_*` variable name matches secret patterns (`SECRET`, `PASSWORD`, `PRIVATE_KEY`, `SERVICE_ROLE`, `DATABASE_URL`, `ACCESS_TOKEN`, etc.). Safe names like `PUBLISHABLE_KEY`, `ANON_KEY`, and `SITE_KEY` are ignored. |
| `route-and-page-conflict` | `error` | `routing` | A route segment directory contains both `page.*` and `route.*`. |
| `route-duplicate-dynamic-param` | `error` | `routing` | Routes name the same dynamic segment differently, e.g. `/users/[id]` and `/users/[userId]/edit`. Route groups are ignored; ordinary, catch-all and optional catch-all segments are checked separately. |
| `client-root-entry` | `warn` | `performance` | `app/**/layout.*` or `app/**/page.*` declares `'use client'`, opting its subtree into client bundling. |
| `env-missing-from-example` | `warn` | `config` | `process.env.*` variable referenced in code is missing from `.env.example` (runs only when an example env file exists). |
| `route-img-element` | `warn` | `performance` | Raw HTML `<img>` element detected instead of `next/image`. |
| `client-unnecessary-directive` | `info` | `performance` | `'use client'` file has no detected hooks, browser globals, event handlers, class components, or known client-only imports. |
| `route-missing-error-boundary` | `info` | `resilience` | Route segment with `page.*` has no `error.tsx` in itself or any ancestor up to `app/`. |
| `route-missing-loading-boundary` | `info` | `resilience` | `async` default-export `page.*` has no `loading.tsx` in itself or any ancestor up to `app/`. |
| `route-missing-not-found` | `info` | `resilience` | App Router project has `page.*` routes but no `not-found.tsx` at the app root (`app/` or `src/app/`). |
| `barrel-wildcard-reexport` | `info` | `performance` | `index.*` file contains 3+ `export * from` statements. |
| `route-missing-metadata` | `info` | `config` | Server Component `page.*` where neither the page nor any ancestor `layout.*` exports `metadata` or `generateMetadata`. |
| `client-heavy-package-import` | `warn` | `performance` | `'use client'` module, or a file reachable from one, imports the root `lodash` or `moment` package. |
| `client-async-component` | `error` | `boundary` | `'use client'` module exports an `async` component (capitalized or `default` export). |
| `route-api-missing-http-export` | `error` | `routing` | App Router `route.*` file exports no HTTP method handler (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`). |
| `route-metadata-in-route-handler` | `warn` | `routing` | App Router `route.*` file exports `metadata`, `generateMetadata`, or `viewport`, which have no effect in Route Handlers. |
| `client-route-segment-config` | `error` | `boundary` | `'use client'` App Router `page.*`, `layout.*`, or `route.*` file exports Next.js route segment config constants (`dynamic`, `revalidate`, `fetchCache`, `runtime`, `preferredRegion`, `maxDuration`, `dynamicParams`). |
| `route-missing-default-export` | `error` | `routing` | App Router `page.*` or `layout.*` file is missing a runtime default export. |

## CLI Options

```text
Usage: app-router-audit [directory] [options]

Options:
  -f, --format <type>     Output format: pretty (default), json, github, compact
  -o, --output <path>     Write the report to a UTF-8 file instead of stdout
      --fail-on <level>   Exit code 1 threshold: error (default), warn, info, none
  -c, --config <path>     Path to JSON config file
      --rule <id>         Run only the specified rule (repeatable or comma-separated)
      --ignore-rule <id>  Skip the specified rule (repeatable or comma-separated)
      --init              Create a starter app-router-audit.config.json and exit
      --list-rules        Print all available rules and exit
  -q, --quiet             Show only error findings in output
      --no-color          Disable ANSI colors in pretty output
  -v, --version           Print version and exit
  -h, --help              Show this help message
```

Options that take a value also accept `--option=value` (for example, `--format=json`).

Use `--format=json --output=reports/audit.json` to save a report without shell
redirection. Relative output paths start at the current working directory;
missing parent directories are created and existing reports are overwritten.

`--format compact` prints one `file:line:col severity [ruleId] message` line per
finding for quickfix lists and CI logs. It produces no output when there are no
findings to display. Use `--quiet` to print only errors; the exit code still
follows `--fail-on`.

### Exit Codes

- `0` — Scan completed and stayed below the `--fail-on` threshold.
- `1` — One or more findings met or exceeded the `--fail-on` threshold.
- `2` — Invalid CLI flags, unreadable config, missing target directory, or unwritable output path.

## Inline Suppressions

Suppress a finding on the next line:

```tsx
// app-router-audit-ignore-next-line route-img-element
<img src="data:image/svg+xml;base64,..." alt="" />
```

Suppress multiple rules or an entire file:

```ts
// app-router-audit-ignore-next-line rule-a, rule-b
// app-router-audit-ignore-file client-unnecessary-directive
```

## Configuration

Run `npx app-router-audit --init` to generate a starter `app-router-audit.config.json`, or create `app-router-audit.config.json` (or `.app-router-auditrc.json`) in your project root:

```json
{
  "ignore": ["generated"],
  "rules": {
    "route-img-element": "error",
    "route-missing-error-boundary": "off"
  },
  "serverOnlyPackages": ["@acme/server-db"],
  "clientPackages": ["@acme/ui-charts"],
  "envExampleFiles": [".env.example"],
  "ignoreEnvNames": ["VERCEL_URL"]
}
```

## GitHub Actions

```yaml
name: App Router Audit

on:
  pull_request:
  push:
    branches: [main]

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npx app-router-audit --format github --fail-on error
```

## Programmatic API

```ts
import { scanProject } from "app-router-audit";

const result = scanProject({
  rootDir: process.cwd(),
  failOn: "error",
});

console.log(result.summary);
console.log(result.findings);
```

## Design Trade-offs & Limitations

To stay **zero-dependency** and scan large repositories in milliseconds, `app-router-audit` uses a comment- and string-aware lexical scanner rather than a full TypeScript compiler AST. This covers the common App Router patterns accurately, including JSX apostrophes, template interpolations, `type`-only imports, and inline `'use server'` actions, while keeping maintenance simple. If you encounter a false positive or false negative, please open an issue with a minimal reproduction snippet!

## Contributing

Contributions are welcome — especially new rules, edge-case fixtures, and false-positive fixes. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the rule authoring guide.

## License

[MIT](./LICENSE)
