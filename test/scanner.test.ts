import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { loadTsPathAliases, resolveImportToFile } from "../src/resolver.js";
import { scanProject } from "../src/scanner.js";

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "app-router-audit-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("scanProject", () => {
  for (const ext of ["mts", "cts", "mjs", "cjs"]) {
    it(`registers .${ext} pages and route handlers without treating dotted filenames as routes`, () => {
      const page = `app/page.${ext}`;
      const route = `app/api/health/route.${ext}`;
      const root = createFixture({
        [page]: "export const title = 'Home';\n",
        [route]: "export const runtime = 'nodejs';\n",
        [`app/other/page.test.${ext}`]: "export {};\n",
      });

      const result = scanProject({
        rootDir: root,
        onlyRules: ["route-missing-default-export", "route-api-missing-http-export"],
      });
      assert.equal(result.summary.routesFound, 2);
      assert.deepEqual(result.findings.map((f) => f.file).sort(), [route, page]);
    });
  }

  it("resolves exact aliases without matching unrelated prefixed packages", () => {
    const root = createFixture({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          paths: { utils: ["./src/utils.ts"], "lib/*": ["./src/*"] },
        },
      }),
      "src/utils.ts": "export const util = 1;",
      "src/date.ts": "export const date = 1;",
      "app/page.tsx": "export default function Page() {}",
    });
    const aliases = loadTsPathAliases(root);
    const utils = path.join(root, "src/utils.ts");
    const date = path.join(root, "src/date.ts");
    const from = path.join(root, "app/page.tsx");
    const files = new Set([utils, date, from]);

    assert.equal(resolveImportToFile("utils", from, aliases, files), utils);
    assert.equal(resolveImportToFile("utils-extra", from, aliases, files), null);
    assert.equal(resolveImportToFile("utils/date", from, aliases, files), null);
    assert.equal(resolveImportToFile("lib/date", from, aliases, files), date);
  });

  it("detects transitive server-only import via tsconfig alias and respects 'use server' RPC boundary", () => {
    const root = createFixture({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@/*": ["src/*"] },
        },
      }),
      "src/lib/db.ts": "import 'server-only';\nexport const db = {};\n",
      "src/lib/shared.ts": "import { db } from '@/lib/db';\nexport const getDb = () => db;\n",
      "src/lib/actions.ts": "'use server';\nimport 'node:fs';\nexport async function save() { return true; }\n",
      "src/components/BadClient.tsx": [
        "'use client';",
        "import { useState } from 'react';",
        "import { getDb } from '@/lib/shared';",
        "export function BadClient() { useState(0); return String(getDb()); }",
      ].join("\n"),
      "src/components/GoodClient.tsx": [
        "'use client';",
        "import { useState } from 'react';",
        "import { save } from '@/lib/actions';",
        "import type { Dirent } from 'node:fs';",
        "export function GoodClient(_d?: Dirent) { useState(0); return <button onClick={() => save()}>Save</button>; }",
      ].join("\n"),
    });

    const result = scanProject({ rootDir: root });
    const boundaryFindings = result.findings.filter((f) => f.ruleId === "client-server-only-import");
    assert.equal(boundaryFindings.length, 1);
    assert.equal(boundaryFindings[0]?.file, "src/components/BadClient.tsx");
    assert.deepEqual(boundaryFindings[0]?.chain, [
      "src/components/BadClient.tsx",
      "src/lib/shared.ts",
      "src/lib/db.ts",
      "server-only",
    ]);
  });

  it("flags strictly Node-only node:* builtins imported in 'use client' modules", () => {
    const root = createFixture({
      "src/components/AsyncHooksClient.tsx": [
        "'use client';",
        "import { AsyncLocalStorage } from 'node:async_hooks';",
        "export function AsyncHooksClient() { return String(typeof AsyncLocalStorage); }",
      ].join("\n"),
      "src/components/ZlibClient.tsx": [
        "'use client';",
        "import { gzipSync } from 'node:zlib';",
        "export function ZlibClient() { return String(typeof gzipSync); }",
      ].join("\n"),
      "src/components/SafeTypeOnly.tsx": [
        "'use client';",
        "import type { IncomingMessage } from 'node:http';",
        "export function SafeTypeOnly(_req?: IncomingMessage) { return null; }",
      ].join("\n"),
    });

    const result = scanProject({ rootDir: root, onlyRules: ["client-server-only-import"] });
    const findings = result.findings.filter((f) => f.ruleId === "client-server-only-import");
    assert.deepEqual(
      findings.map((f) => f.file).sort(),
      ["src/components/AsyncHooksClient.tsx", "src/components/ZlibClient.tsx"],
    );
    assert.deepEqual(
      findings.map((f) => f.chain?.at(-1)).sort(),
      ["node:async_hooks", "node:zlib"],
    );
  });

  it("flags metadata exports, misplaced directives, invalid server action exports, and page/route conflicts", () => {
    const root = createFixture({
      "app/layout.tsx": [
        "'use client';",
        "export const metadata = { title: 'Oops' };",
        "export default function Layout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }",
      ].join("\n"),
      "app/dashboard/page.tsx": "export default async function Page() { return <div />; }\n",
      "app/dashboard/route.ts": "export async function GET() { return new Response('ok'); }\n",
      "app/components/Late.tsx": "import React from 'react';\n'use client';\nexport function Late() { return <div />; }\n",
      "app/actions.ts": [
        "'use server';",
        "export const ALLOWED = async () => 'ok';",
        "export const BAD_CONST = 123;",
        "export function badSync() { return 1; }",
      ].join("\n"),
    });

    const result = scanProject({ rootDir: root });
    const ids = new Set(result.findings.map((f) => f.ruleId));

    assert.ok(ids.has("client-metadata-export"));
    assert.ok(ids.has("client-root-entry"));
    assert.ok(ids.has("route-and-page-conflict"));
    assert.ok(ids.has("client-directive-misplaced"));
    assert.ok(ids.has("use-server-non-async-export"));
    assert.ok(ids.has("route-missing-error-boundary"));
    assert.ok(ids.has("route-missing-loading-boundary"));

    const serverActionFindings = result.findings.filter(
      (f) => f.ruleId === "use-server-non-async-export",
    );
    assert.equal(serverActionFindings.length, 2);
  });

  it("handles env rules without false positives on public publishable keys", () => {
    const root = createFixture({
      ".env.example": "KNOWN_VAR=\nNEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=\n",
      "app/config.ts": [
        "export const a = process.env.KNOWN_VAR;",
        "export const b = process.env.NODE_ENV;",
        "export const c = process.env.MISSING_API_URL;",
        "export const d = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;",
        "export const e = process.env.NEXT_PUBLIC_STRIPE_SECRET;",
      ].join("\n"),
    });

    const result = scanProject({ rootDir: root });
    const secretFindings = result.findings.filter((f) => f.ruleId === "env-public-secret-name");
    assert.equal(secretFindings.length, 1);
    assert.match(secretFindings[0]!.message, /NEXT_PUBLIC_STRIPE_SECRET/);

    const missingFindings = result.findings.filter((f) => f.ruleId === "env-missing-from-example");
    assert.deepEqual(
      missingFindings.map((f) => f.message.match(/'([^']+)'/)?.[1]).sort(),
      ["MISSING_API_URL", "NEXT_PUBLIC_STRIPE_SECRET"],
    );
  });

  it("flags secret-looking NEXT_PUBLIC_ names but not safe public keys or server-only names", () => {
    const flagged = [
      "NEXT_PUBLIC_DATABASE_URL",
      "NEXT_PUBLIC_SERVICE_ROLE_KEY",
      "NEXT_PUBLIC_JWT_SECRET",
      "NEXT_PUBLIC_SMTP_PASS",
    ];
    // PASSWORD also matches a secret pattern; these public keys must take precedence.
    const ignored = [
      "NEXT_PUBLIC_PASSWORD_RESET_PUBLIC_KEY",
      "NEXT_PUBLIC_PASSWORD_RESET_SITE_KEY",
      "NEXT_PUBLIC_PASSWORD_RESET_ANON_KEY",
      "NEXT_PUBLIC_PASSWORD_RESET_PUBLISHABLE_KEY",
      "DATABASE_URL",
      "SMTP_PASS",
    ];
    const root = createFixture({
      "app/config.ts": [...flagged, ...ignored].map((name) => `void process.env.${name};`).join("\n"),
    });

    const { findings } = scanProject({ rootDir: root, onlyRules: ["env-public-secret-name"] });
    assert.deepEqual(findings.map((f) => f.message.match(/'([^']+)'/)?.[1]), flagged);
  });

  it("deduplicates public secret findings per variable and line within each file", () => {
    const database = "process.env.NEXT_PUBLIC_DATABASE_URL";
    const root = createFixture({
      "app/a.ts": [
        `[${database}, ${database}, process.env.NEXT_PUBLIC_SMTP_PASS];`,
        `void ${database};`,
      ].join("\n"),
      "app/b.ts": `void ${database};`,
    });

    const { findings } = scanProject({ rootDir: root, onlyRules: ["env-public-secret-name"] });
    assert.deepEqual(
      findings.map((f) => [f.file, f.line, f.message.match(/'([^']+)'/)?.[1]]),
      [
        ["app/a.ts", 1, "NEXT_PUBLIC_DATABASE_URL"],
        ["app/a.ts", 1, "NEXT_PUBLIC_SMTP_PASS"],
        ["app/a.ts", 2, "NEXT_PUBLIC_DATABASE_URL"],
        ["app/b.ts", 1, "NEXT_PUBLIC_DATABASE_URL"],
      ],
    );
  });

  for (const ext of ["cts", "cjs"]) {
    it(`flags index.${ext} only at three or more wildcard re-exports`, () => {
      const two = "export * from './a';\nexport * from './b';";
      const three = `${two}\nexport * from './c';`;
      const flagged = `lib/large/index.${ext}`;
      const rootDir = createFixture({
        [flagged]: three,
        [`lib/small/index.${ext}`]: two,
        [`lib/helpers.${ext}`]: three,
      });

      const { findings } = scanProject({ rootDir, onlyRules: ["barrel-wildcard-reexport"] });
      assert.deepEqual(findings.map((f) => f.file), [flagged]);
    });
  }

  it("respects inline suppressions, ancestor boundaries, client packages, and barrel detection", () => {
    const root = createFixture({
      "app/error.tsx": "'use client';\nexport default function ErrorPage() { return <p>Err</p>; }\n",
      "app/loading.tsx": "export default function Loading() { return <p>Loading</p>; }\n",
      "app/nested/page.tsx": [
        "export default async function NestedPage() {",
        "  // app-router-audit-ignore-next-line route-img-element",
        "  return <img src='/ok.png' alt='ok' />;",
        "}",
      ].join("\n"),
      "components/MotionBox.tsx": [
        "'use client';",
        "import { motion } from 'framer-motion';",
        "export function MotionBox() { return <motion.div />; }",
      ].join("\n"),
      "components/StaticClient.tsx": [
        "'use client';",
        "export function StaticClient() { return <p>Hello</p>; }",
      ].join("\n"),
      "lib/index.ts": [
        "export * from './a';",
        "export * from './b';",
        "export * from './c';",
      ].join("\n"),
    });

    const result = scanProject({ rootDir: root });
    const ids = result.findings.map((f) => f.ruleId);

    assert.equal(ids.includes("route-img-element"), false);
    assert.equal(ids.includes("route-missing-error-boundary"), false);
    assert.equal(ids.includes("route-missing-loading-boundary"), false);
    assert.ok(ids.includes("barrel-wildcard-reexport"));

    const unnecessary = result.findings.filter((f) => f.ruleId === "client-unnecessary-directive");
    assert.equal(unnecessary.length, 1);
    assert.equal(unnecessary[0]?.file, "components/StaticClient.tsx");
    assert.equal(result.passed, true);
  });

  it("flags a conflicting parameter once even when several pages use it", () => {
    const rootDir = createFixture({
      "app/users/[id]/page.tsx": "",
      "app/users/[userId]/edit/page.tsx": "",
      "app/users/[userId]/settings/page.tsx": "",
    });
    const result = scanProject({ rootDir, onlyRules: ["route-duplicate-dynamic-param"] });
    assert.equal(result.findings.length, 1);
    const finding = result.findings[0]!;
    assert.equal(finding.severity, "error");
    assert.equal(finding.category, "routing");
    assert.match(finding.message, /\[id\]/);
    assert.match(finding.message, /\[userId\]/);
  });

  it("checks nested parameters across groups and parallel slots in src/app", () => {
    const rootDir = createFixture({
      "src/app/(public)/teams/[team]/users/[id]/page.tsx": "",
      "src/app/(admin)/teams/[team]/@panel/users/[userId]/edit/page.tsx": "",
    });
    const result = scanProject({ rootDir, onlyRules: ["route-duplicate-dynamic-param"] });
    assert.equal(result.findings.length, 1);
    assert.match(result.findings[0]!.message, /\[userId\]/);
  });

  for (const [first, second] of [["[...slug]", "[...path]"], ["[[...slug]]", "[[...path]]"]]) {
    it(`flags conflicting ${first} and ${second} route handlers`, () => {
      const rootDir = createFixture({
        [`app/api/${first}/route.ts`]: "",
        [`app/api/${second}/route.ts`]: "",
      });
      const result = scanProject({ rootDir, onlyRules: ["route-duplicate-dynamic-param"] });
      assert.equal(result.findings.length, 1);
    });
  }

  it("allows consistent names, distinct prefixes and different parameter kinds", () => {
    const rootDir = createFixture({
      "app/(public)/users/[id]/page.tsx": "",
      "app/(admin)/users/[id]/edit/page.tsx": "",
      "app/users/[id]/posts/[postId]/page.tsx": "",
      "app/(admin)/teams/[team]/page.tsx": "",
      "app/users/[...rest]/page.tsx": "",
      "app/docs/[id]/page.tsx": "",
      "app/docs/[[...slug]]/page.tsx": "",
      "app/users/[unused]/layout.tsx": "",
      "app/users/[other]/_private/page.tsx": "",
    });
    const result = scanProject({ rootDir, onlyRules: ["route-duplicate-dynamic-param"] });
    assert.deepEqual(result.findings, []);
  });

  it("flags an app root without not-found, and stays quiet when one exists or there is no app dir", () => {
    const missing = createFixture({
      "app/layout.tsx":
        "export default function Layout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }\n",
      "app/page.tsx": "export default function Page() { return <div />; }\n",
    });
    const missingFindings = scanProject({ rootDir: missing }).findings.filter(
      (f) => f.ruleId === "route-missing-not-found",
    );
    assert.equal(missingFindings.length, 1);
    assert.equal(missingFindings[0]?.severity, "info");
    assert.equal(missingFindings[0]?.file, "app/layout.tsx");

    const withNotFound = createFixture({
      "src/app/page.tsx": "export default function Page() { return <div />; }\n",
      "src/app/not-found.tsx": "export default function NotFound() { return <p>404</p>; }\n",
    });
    assert.equal(
      scanProject({ rootDir: withNotFound }).findings.some(
        (f) => f.ruleId === "route-missing-not-found",
      ),
      false,
    );

    const noAppDir = createFixture({
      "pages/index.tsx": "export default function Page() { return <div />; }\n",
    });
    assert.equal(
      scanProject({ rootDir: noAppDir }).findings.some(
        (f) => f.ruleId === "route-missing-not-found",
      ),
      false,
    );
  });

  it("applies custom JSON config overrides", () => {
    const root = createFixture({
      "app-router-audit.config.json": JSON.stringify({
        rules: {
          "route-img-element": "error",
          "route-missing-error-boundary": "off",
        },
      }),
      "app/page.tsx": "export default function Page() { return <img src='/a.png' alt='a' />; }\n",
    });

    const result = scanProject({ rootDir: root });
    assert.equal(result.passed, false);
    assert.equal(result.summary.errors, 1);
    assert.equal(result.findings[0]?.ruleId, "route-img-element");
    assert.equal(result.findings[0]?.severity, "error");
    assert.equal(
      result.findings.some((f) => f.ruleId === "route-missing-error-boundary"),
      false,
    );
  });

  it("skips gitignored folders, custom Next.js build output dirs, minified files, and internal NEXT_PRIVATE_* env vars", () => {
    const root = createFixture({
      ".gitignore": "generated-out/\n",
      ".env.example": "APP_URL=\n",
      "generated-out/index.ts": "export const x = process.env.IGNORED_GEN_VAR;\n",
      "custom-build/BUILD_ID": "abc123",
      "custom-build/server/app/page.js": "export const y = process.env.CUSTOM_BUILD_VAR;\n",
      "custom-build/static/chunk.js": "",
      "public/vendor.min.js": "console.log(process.env.MINIFIED_VAR);\n",
      "app/page.tsx": [
        "export const a = process.env.NEXT_PRIVATE_DEBUG_MODE;",
        "export const b = process.env.APP_URL;",
        "export default function Page() { return <p>ok</p>; }",
      ].join("\n"),
    });

    const result = scanProject({ rootDir: root });
    assert.equal(result.summary.filesScanned, 1);
    assert.equal(
      result.findings.some((f) => f.ruleId === "env-missing-from-example"),
      false,
    );
  });
});

describe("route-api-missing-http-export", () => {
  const ruleId = "route-api-missing-http-export";

  it("flags route files without any HTTP method export", () => {
    const root = createFixture({
      "app/api/default/route.ts": "export default function handler() {\n  return new Response('ok');\n}\n",
      "app/api/helpers/route.ts": "export function buildResponse() {\n  return new Response('ok');\n}\n",
      "app/api/empty/route.js": "// nothing exported\n",
      "app/api/lowercase/route.ts": "export async function get() {\n  return new Response('ok');\n}\n",
      "app/api/type-only/route.ts": "type GET = () => Response;\nexport type { GET };\n",
      "app/api/type-alias/route.ts": "export type GET = () => Response;\n",
      "app/api/interface-only/route.ts": "export interface POST { ok: boolean }\n",
    });

    const result = scanProject({ rootDir: root });
    const files = result.findings.filter((f) => f.ruleId === ruleId).map((f) => f.file).sort();
    assert.deepEqual(files, [
      "app/api/default/route.ts",
      "app/api/empty/route.js",
      "app/api/helpers/route.ts",
      "app/api/interface-only/route.ts",
      "app/api/lowercase/route.ts",
      "app/api/type-alias/route.ts",
      "app/api/type-only/route.ts",
    ]);
    const finding = result.findings.find((f) => f.ruleId === ruleId)!;
    assert.equal(finding.severity, "error");
    assert.equal(finding.category, "routing");
  });

  it("accepts declared, const, local list, and re-exported HTTP method handlers", () => {
    const root = createFixture({
      "app/api/fn/route.ts": "export async function GET() {\n  return new Response('ok');\n}\n",
      "app/api/const/route.ts": "export const POST = async () => new Response('ok');\n",
      "app/api/list/route.ts": "function handler() {\n  return new Response('ok');\n}\nexport { handler as DELETE };\n",
      "app/api/reexport/route.ts": "export { GET, POST } from './handlers';\n",
      "app/api/reexport/handlers.ts": "export function GET() {}\nexport function POST() {}\n",
      "app/api/wildcard/route.ts": "export * from './handlers';\n",
      "app/api/wildcard/handlers.ts": "export function PUT() {}\n",
      "app/api/comment/route.ts": "// export function GET() {}\nexport default function handler() {}\n",
      "app/not-a-route/page.tsx": "export default function Page() { return null; }\n",
    });

    const result = scanProject({ rootDir: root });
    const files = result.findings.filter((f) => f.ruleId === ruleId).map((f) => f.file);
    assert.deepEqual(files, ["app/api/comment/route.ts"]);
  });
});




describe("client-async-component", () => {
  const ruleId = "client-async-component";

  it("flags async components exported from 'use client' modules", () => {
    const root = createFixture({
      "app/dashboard.tsx": "'use client';\nexport default async function Dashboard() {\n  return <div />;\n}\n",
      "app/profile.tsx": "'use client';\nexport async function ProfileCard() {\n  return <section />;\n}\n",
      "app/card.tsx": "'use client';\nexport const Card = async () => <div />;\n",
      "app/arrow.tsx": "'use client';\nexport default async () => <div />;\n",
    });

    const result = scanProject({ rootDir: root });
    const files = result.findings.filter((f) => f.ruleId === ruleId).map((f) => f.file).sort();
    assert.deepEqual(files, ["app/arrow.tsx", "app/card.tsx", "app/dashboard.tsx", "app/profile.tsx"]);
    const finding = result.findings.find((f) => f.ruleId === ruleId)!;
    assert.equal(finding.severity, "error");
    assert.equal(finding.category, "boundary");
  });

  it("ignores server components, lowercase async helpers, and 'use server' modules", () => {
    const root = createFixture({
      "app/server-page.tsx": "export default async function Page() {\n  return <div />;\n}\n",
      "app/helpers.tsx": "'use client';\nexport async function fetchData() {\n  return [];\n}\nexport const loadItems = async () => [];\nexport function Button() {\n  return <button />;\n}\n",
      "app/actions.ts": "'use server';\nexport async function SaveForm() {\n  return true;\n}\n",
      "app/sync-default.tsx": "'use client';\nconst Widget = () => <div />;\nexport default Widget;\n",
      "app/comment.tsx": "'use client';\n// export default async () => <div />;\nexport default function Real() {\n  return <div />;\n}\n",
    });

    const result = scanProject({ rootDir: root });
    const files = result.findings.filter((f) => f.ruleId === ruleId).map((f) => f.file);
    assert.deepEqual(files, []);
  });
});

describe("client-heavy-package-import", () => {
  const ruleId = "client-heavy-package-import";

  it("warns on root lodash/moment imports from client modules and their dependencies", () => {
    const root = createFixture({
      "app/a.tsx": "'use client';\nimport _ from 'lodash';\nexport const a = () => _;\n",
      "app/b.tsx": "'use client';\nimport moment from 'moment';\nexport const b = () => moment;\n",
      "app/c.tsx": "'use client';\nimport { fmt } from '../lib/dates';\nexport const c = () => fmt;\n",
      "lib/dates.ts": "import moment from 'moment';\nexport const fmt = moment;\n",
      "app/d.tsx": "'use client';\nconst load = () => import('lodash');\nexport const d = load;\n",
    });

    const result = scanProject({ rootDir: root });
    const findings = result.findings.filter((f) => f.ruleId === ruleId);
    assert.deepEqual(findings.map((f) => f.file).sort(), ["app/a.tsx", "app/b.tsx", "app/c.tsx", "app/d.tsx"]);
    assert.equal(findings[0]?.severity, "warn");
    assert.equal(findings[0]?.category, "performance");
    const transitive = findings.find((f) => f.file === "app/c.tsx")!;
    assert.deepEqual(transitive.chain, ["app/c.tsx", "lib/dates.ts", "moment"]);
  });

  it("ignores subpath imports, type-only imports, and server-only modules", () => {
    const root = createFixture({
      "app/sub.tsx": "'use client';\nimport debounce from 'lodash/debounce';\nexport const sub = debounce;\n",
      "app/types.tsx": "'use client';\nimport type { Moment } from 'moment';\nimport { type LoDashStatic } from 'lodash';\nexport type T = Moment | LoDashStatic;\n",
      "app/server.ts": "import _ from 'lodash';\nimport moment from 'moment';\nexport const s = [_, moment];\n",
      "app/similar.tsx": "'use client';\nimport x from 'lodash-es';\nimport y from 'moment-timezone';\nexport const z = [x, y];\n",
    });

    const result = scanProject({ rootDir: root });
    const files = result.findings.filter((f) => f.ruleId === ruleId).map((f) => f.file);
    assert.deepEqual(files, []);
  });
});

describe("route-missing-metadata", () => {
  const ruleId = "route-missing-metadata";

  it("reports server pages without metadata in the page or ancestor layouts", () => {
    const root = createFixture({
      "app/layout.tsx": "export default function RootLayout({ children }: { children: unknown }) { return children; }\n",
      "app/pricing/page.tsx": "export default function Pricing() { return null; }\n",
      "app/client/page.tsx": "'use client';\nexport default function ClientPage() { return null; }\n",
      "src-unused.ts": "export const x = 1;\n",
    });

    const result = scanProject({ rootDir: root });
    const findings = result.findings.filter((f) => f.ruleId === ruleId);
    assert.deepEqual(findings.map((f) => f.file), ["app/pricing/page.tsx"]);
    assert.equal(findings[0]?.severity, "info");
    assert.equal(findings[0]?.category, "config");
  });

  it("stays quiet when the page or an ancestor layout exports metadata or generateMetadata", () => {
    const root = createFixture({
      "app/layout.tsx": "export default function RootLayout({ children }: { children: unknown }) { return children; }\n",
      "app/own/page.tsx": "export const metadata = { title: 'Own' };\nexport default function Own() { return null; }\n",
      "app/gen/page.tsx": "export async function generateMetadata() { return { title: 'Gen' }; }\nexport default function Gen() { return null; }\n",
      "app/listed/page.tsx": "const metadata = { title: 'Listed' };\nexport { metadata };\nexport default function Listed() { return null; }\n",
      "app/blog/layout.tsx": "export const metadata = { title: 'Blog' };\nexport default function BlogLayout({ children }: { children: unknown }) { return children; }\n",
      "app/blog/post/page.tsx": "export default function Post() { return null; }\n",
      "app/typed/page.tsx": "export type metadata = { title: string };\nexport default function Typed() { return null; }\n",
    });

    const result = scanProject({ rootDir: root });
    const files = result.findings.filter((f) => f.ruleId === ruleId).map((f) => f.file);
    assert.deepEqual(files, ["app/typed/page.tsx"]);
  });

  it("does not treat a layout in a child segment or metadata on a non-layout file as inherited", () => {
    const root = createFixture({
      "app/shop/page.tsx": "export default function Shop() { return null; }\n",
      "app/shop/item/layout.tsx": "export const metadata = { title: 'Item' };\nexport default function ItemLayout({ children }: { children: unknown }) { return children; }\n",
      "app/shop/item/page.tsx": "export default function Item() { return null; }\n",
    });

    const result = scanProject({ rootDir: root });
    const files = result.findings.filter((f) => f.ruleId === ruleId).map((f) => f.file).sort();
    assert.deepEqual(files, ["app/shop/page.tsx"]);
  });
});

describe("client-route-segment-config", () => {
  const ruleId = "client-route-segment-config";

  it("flags route segment config exports in 'use client' page, layout, and route files", () => {
    const root = createFixture({
      "app/page.tsx": "'use client';\nexport const dynamic = 'force-dynamic';\nexport const revalidate = 60;\nexport default function Page() { return null; }\n",
      "app/layout.tsx": "'use client';\nexport const runtime = 'edge';\nexport default function Layout({ children }: { children: unknown }) { return children; }\n",
      "app/api/route.ts": "'use client';\nexport const maxDuration = 30;\nexport async function GET() { return new Response('ok'); }\n",
    });

    const result = scanProject({ rootDir: root });
    const findings = result.findings.filter((f) => f.ruleId === ruleId);
    assert.equal(findings.length, 4);
    assert.deepEqual(
      findings.map((f) => f.file).sort(),
      ["app/api/route.ts", "app/layout.tsx", "app/page.tsx", "app/page.tsx"],
    );
    assert.equal(findings[0]?.severity, "error");
    assert.equal(findings[0]?.category, "boundary");
  });

  it("allows Server Component config exports and type/interface exports", () => {
    const root = createFixture({
      "app/server/page.tsx": "export const dynamic = 'force-dynamic';\nexport const fetchCache = 'force-no-store';\nexport default function Page() { return null; }\n",
      "app/typed/page.tsx": "'use client';\nexport type dynamic = string;\nexport interface runtime { name: string }\nexport default function Page() { return null; }\n",
      "app/helper.ts": "'use client';\nexport const preferredRegion = 'iad1';\n",
    });

    const result = scanProject({ rootDir: root });
    const findings = result.findings.filter((f) => f.ruleId === ruleId);
    assert.deepEqual(findings, []);
  });
});

describe("route-metadata-in-route-handler", () => {
  const ruleId = "route-metadata-in-route-handler";

  it("flags metadata, generateMetadata, and viewport exports in route.* files", () => {
    const root = createFixture({
      "app/api/a/route.ts": "export const metadata = { title: 'API' };\nexport async function GET() { return new Response('ok'); }\n",
      "app/api/b/route.ts": "export async function generateMetadata() { return { title: 'B' }; }\nexport const viewport = { width: 'device-width' };\nexport async function GET() { return new Response('ok'); }\n",
    });

    const result = scanProject({ rootDir: root });
    const findings = result.findings.filter((f) => f.ruleId === ruleId);
    assert.equal(findings.length, 3);
    assert.deepEqual(
      findings.map((f) => f.file).sort(),
      ["app/api/a/route.ts", "app/api/b/route.ts", "app/api/b/route.ts"],
    );
    assert.equal(findings[0]?.severity, "warn");
    assert.equal(findings[0]?.category, "routing");
  });

  it("ignores page.tsx files and type/interface exports in route.* files", () => {
    const root = createFixture({
      "app/page.tsx": "export const metadata = { title: 'Home' };\nexport const viewport = { width: 'device-width' };\nexport default function Page() { return null; }\n",
      "app/api/typed/route.ts": "export type metadata = { title: string };\nexport interface viewport { width: string }\nexport async function GET() { return new Response('ok'); }\n",
    });

    const result = scanProject({ rootDir: root });
    const findings = result.findings.filter((f) => f.ruleId === ruleId);
    assert.deepEqual(findings, []);
  });
});

describe("route-missing-default-export", () => {
  const ruleId = "route-missing-default-export";

  it("reports page and layout files missing a runtime default export", () => {
    const root = createFixture({
      "app/layout.tsx": "export function Layout({ children }: { children: unknown }) { return children; }\n",
      "app/page.tsx": "export function Page() { return null; }\n",
      "app/type-only/page.tsx": "type Page = () => null;\nexport type { Page as default };\n",
      "app/api/route.ts": "export async function GET() { return new Response('ok'); }\n",
    });

    const result = scanProject({ rootDir: root });
    const findings = result.findings.filter((f) => f.ruleId === ruleId);
    assert.deepEqual(
      findings.map((f) => f.file).sort(),
      ["app/layout.tsx", "app/page.tsx", "app/type-only/page.tsx"],
    );
    assert.equal(findings[0]?.severity, "error");
    assert.equal(findings[0]?.category, "routing");
  });

  it("accepts default function/class/expression exports and runtime re-exports as default", () => {
    const root = createFixture({
      "app/layout.tsx": "export default function RootLayout({ children }: { children: unknown }) { return children; }\n",
      "app/fn/page.tsx": "export default function FnPage() { return null; }\n",
      "app/cls/page.tsx": "export default class ClsPage {}\n",
      "app/expr/page.tsx": "const Expr = () => null;\nexport default Expr;\n",
      "app/aliased/page.tsx": "const Aliased = () => null;\nexport { Aliased as default };\n",
    });

    const result = scanProject({ rootDir: root });
    const findings = result.findings.filter((f) => f.ruleId === ruleId);
    assert.deepEqual(findings, []);
  });
});
