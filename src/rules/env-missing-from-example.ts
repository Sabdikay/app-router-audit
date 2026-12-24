import type { Finding, RuleDefinition } from "../types.js";

const INTERNAL_ENV_PREFIXES = ["NEXT_PRIVATE_", "NEXT_OTEL_", "__NEXT_"];

function isInternalFrameworkEnv(name: string): boolean {
  return INTERNAL_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
}

export const envMissingFromExampleRule: RuleDefinition = {
  id: "env-missing-from-example",
  defaultSeverity: "warn",
  category: "config",
  description:
    "Reports process.env variables referenced in source code that are missing from .env.example.",
  check(ctx, config) {
    const findings: Finding[] = [];
    if (!ctx.envExampleKeys) return findings;

    const exampleFile = ctx.envExampleFile ?? config.envExampleFiles[0] ?? ".env.example";
    const ignored = new Set(config.ignoreEnvNames);

    for (const file of ctx.files.values()) {
      const reportedInFile = new Set<string>();
      for (const usage of file.parsed.envUsages) {
        if (ignored.has(usage.name)) continue;
        if (isInternalFrameworkEnv(usage.name)) continue;
        if (ctx.envExampleKeys.has(usage.name)) continue;
        if (reportedInFile.has(usage.name)) continue;
        reportedInFile.add(usage.name);

        findings.push({
          ruleId: this.id,
          severity: this.defaultSeverity,
          category: this.category,
          file: file.relPath,
          line: usage.line,
          column: usage.column,
          message: `Environment variable '${usage.name}' is referenced in code but missing from ${exampleFile}.`,
          hint: `Add '${usage.name}=' (with a safe placeholder or comment) to your example env file, or list it in \`ignoreEnvNames\` in your config.`,
        });
      }
    }

    return findings;
  },
};
