import fs from "node:fs";
import path from "node:path";
import { formatCompact, formatGitHub, formatJson, formatPretty, formatRulesList } from "./formatters.js";
import { ALL_RULES } from "./rules/index.js";
import { scanProject } from "./scanner.js";

type OutputFormat = "pretty" | "json" | "github" | "compact";
type FailOnLevel = "error" | "warn" | "info" | "none";

interface ParsedArgs {
  targetDir: string;
  format: OutputFormat;
  failOn: FailOnLevel;
  configPath?: string;
  outputPath?: string;
  onlyRules: string[];
  ignoreRules: string[];
  init: boolean;
  listRules: boolean;
  showHelp: boolean;
  showVersion: boolean;
  noColor: boolean;
  quiet: boolean;
}

const HELP_TEXT = `Usage: app-router-audit [directory] [options]

Fast, zero-dependency static auditor for Next.js App Router projects.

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

Value-taking options also accept the --option=value form (e.g. --format=json).

Examples:
  npx app-router-audit --init
  npx app-router-audit
  npx app-router-audit ./my-app --fail-on warn
  npx app-router-audit --format json --output reports/audit.json
  npx app-router-audit --format github --fail-on error
`;

function readPackageVersion(): string {
  try {
    const pkgUrl = new URL("../package.json", import.meta.url);
    const pkg = JSON.parse(fs.readFileSync(pkgUrl, "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function splitRuleIds(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseArgs(argv: string[]): ParsedArgs {
  const args: ParsedArgs = {
    targetDir: ".",
    format: "pretty",
    failOn: "error",
    onlyRules: [],
    ignoreRules: [],
    init: false,
    listRules: false,
    showHelp: false,
    showVersion: false,
    noColor: Boolean(process.env.NO_COLOR),
    quiet: false,
  };

  let positionalSet = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    const equals = token.indexOf("=");
    const option = equals === -1 ? token : token.slice(0, equals);
    const takeValue = () => equals === -1 ? argv[++i] : token.slice(equals + 1);
    if (token === "-h" || token === "--help") {
      args.showHelp = true;
    } else if (token === "-v" || token === "--version") {
      args.showVersion = true;
    } else if (token === "--init") {
      args.init = true;
    } else if (token === "--list-rules") {
      args.listRules = true;
    } else if (token === "--no-color") {
      args.noColor = true;
    } else if (token === "-q" || token === "--quiet") {
      args.quiet = true;
    } else if (option === "-f" || option === "--format") {
      const value = takeValue();
      if (value !== "pretty" && value !== "json" && value !== "github" && value !== "compact") {
        throw new Error(`Invalid format '${value ?? ""}'. Expected pretty, json, github, or compact.`);
      }
      args.format = value;
    } else if (option === "--fail-on") {
      const value = takeValue();
      if (value !== "error" && value !== "warn" && value !== "info" && value !== "none") {
        throw new Error(`Invalid --fail-on level '${value ?? ""}'. Expected error, warn, info, or none.`);
      }
      args.failOn = value;
    } else if (option === "-o" || option === "--output") {
      const value = takeValue();
      if (!value || (equals === -1 && value.startsWith("-"))) throw new Error("Missing path after --output.");
      args.outputPath = value;
    } else if (option === "-c" || option === "--config") {
      const value = takeValue();
      if (!value) throw new Error("Missing path after --config.");
      args.configPath = value;
    } else if (option === "--rule") {
      const value = takeValue();
      if (!value) throw new Error("Missing rule ID after --rule.");
      args.onlyRules.push(...splitRuleIds(value));
    } else if (option === "--ignore-rule") {
      const value = takeValue();
      if (!value) throw new Error("Missing rule ID after --ignore-rule.");
      args.ignoreRules.push(...splitRuleIds(value));
    } else if (token.startsWith("-")) {
      throw new Error(`Unknown option: ${token}`);
    } else if (!positionalSet) {
      args.targetDir = token;
      positionalSet = true;
    } else {
      throw new Error(`Unexpected extra argument: ${token}`);
    }
  }

  return args;
}

const STARTER_CONFIG = {
  ignore: [] as string[],
  rules: {} as Record<string, string>,
  serverOnlyPackages: [] as string[],
  clientPackages: [] as string[],
  envExampleFiles: [] as string[],
  ignoreEnvNames: [] as string[],
};

function initConfigFile(rootDir: string): number {
  const configPath = path.join(rootDir, "app-router-audit.config.json");
  const content = `${JSON.stringify(STARTER_CONFIG, null, 2)}\n`;
  try {
    fs.writeFileSync(configPath, content, { encoding: "utf8", flag: "wx" });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      process.stderr.write(`Error: Config file already exists: ${configPath}\n`);
      return 2;
    }
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: Failed to create config file: ${message}\n`);
    return 2;
  }
  process.stdout.write(`Created ${configPath}\n`);
  return 0;
}

export async function runCli(argv: string[]): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\nRun 'app-router-audit --help' for usage.\n`);
    return 2;
  }

  if (args.showHelp) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (args.showVersion) {
    process.stdout.write(`${readPackageVersion()}\n`);
    return 0;
  }

  if (args.listRules) {
    process.stdout.write(`${formatRulesList(ALL_RULES)}\n`);
    return 0;
  }

  const rootDir = path.resolve(args.targetDir);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    process.stderr.write(`Error: Directory not found: ${rootDir}\n`);
    return 2;
  }

  if (args.init) {
    return initConfigFile(rootDir);
  }

  try {
    const result = scanProject({
      rootDir,
      configPath: args.configPath,
      failOn: args.failOn,
      onlyRules: args.onlyRules,
      ignoreRules: args.ignoreRules,
    });

    const displayResult = args.quiet
      ? {
          ...result,
          findings: result.findings.filter((f) => f.severity === "error"),
        }
      : result;

    let report: string;
    if (args.format === "json") {
      report = formatJson(result);
    } else if (args.format === "github") {
      report = formatGitHub(displayResult);
    } else if (args.format === "compact") {
      report = formatCompact(displayResult);
    } else {
      const useColor = !args.outputPath && !args.noColor && Boolean(process.stdout.isTTY);
      report = formatPretty(displayResult, useColor);
    }

    const output = report ? `${report}\n` : "";
    if (args.outputPath) {
      try {
        fs.mkdirSync(path.dirname(args.outputPath), { recursive: true });
        fs.writeFileSync(args.outputPath, output, "utf8");
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`Error: Failed to write output to '${args.outputPath}': ${message}\n`);
        return 2;
      }
    } else if (output) {
      process.stdout.write(output);
    }

    return result.passed ? 0 : 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n`);
    return 2;
  }
}
