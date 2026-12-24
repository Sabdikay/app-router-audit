import path from "node:path";
import type { Finding, RuleDefinition } from "../types.js";

const WILDCARD_THRESHOLD = 3;

export const barrelWildcardReexportRule: RuleDefinition = {
  id: "barrel-wildcard-reexport",
  defaultSeverity: "info",
  category: "performance",
  description:
    "Flags index barrel files with 3+ wildcard `export * from` statements that can slow Next.js dev/build and weaken tree-shaking.",
  check(ctx) {
    const findings: Finding[] = [];

    for (const file of ctx.files.values()) {
      const base = path.posix.basename(file.relPath);
      if (!/^index\.(ts|tsx|js|jsx|mts|mjs|cts|cjs)$/.test(base)) continue;

      const wildcards = file.parsed.imports.filter((imp) => imp.isWildcardReexport);
      if (wildcards.length < WILDCARD_THRESHOLD) continue;

      const first = wildcards[0]!;
      findings.push({
        ruleId: this.id,
        severity: this.defaultSeverity,
        category: this.category,
        file: file.relPath,
        line: first.line,
        column: first.column,
        message: `Barrel file '${file.relPath}' contains ${wildcards.length} wildcard re-exports (\`export * from\`).`,
        hint: "Prefer direct module imports or explicit named exports so Next.js/bundlers compile fewer unused modules on each route.",
      });
    }

    return findings;
  },
};
