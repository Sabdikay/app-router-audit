import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const BIN_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../bin/app-router-audit.js",
);

const tempDirs: string[] = [];

function createTempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "app-router-audit-cli-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

function runBin(args: string[], cwd?: string) {
  return spawnSync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    encoding: "utf8",
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("CLI", () => {
  it("supports --help, --version, and --list-rules", () => {
    const help = runBin(["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Usage: app-router-audit/);
    assert.match(help.stdout, /--init/);
    assert.match(help.stdout, /-o, --output <path>/);
    assert.match(help.stdout, /--format[^\n]*\bcompact\b/);
    assert.match(help.stdout, /--option=value/);

    const version = runBin(["--version"]);
    assert.equal(version.status, 0);
    assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/);

    const rules = runBin(["--list-rules"]);
    assert.equal(rules.status, 0);
    assert.match(rules.stdout, /client-server-only-import/);
  });

  it("outputs valid JSON and GitHub annotations and respects --fail-on", () => {
    const dir = createTempProject({
      "app/page.tsx": "export default function Page() { return <img src='/x.png' alt='x' />; }\n",
    });

    const jsonPass = runBin([dir, "--format", "json"]);
    assert.equal(jsonPass.status, 0);
    const parsed = JSON.parse(jsonPass.stdout) as {
      passed: boolean;
      summary: { warnings: number };
      findings: Array<{ ruleId: string }>;
    };
    assert.equal(parsed.passed, true);
    assert.equal(parsed.summary.warnings, 1);
    assert.ok(parsed.findings.some((f) => f.ruleId === "route-img-element"));

    const warnFail = runBin([dir, "--fail-on", "warn", "--format", "github"]);
    assert.equal(warnFail.status, 1);
    assert.match(warnFail.stdout, /^::warning file=app\/page\.tsx,/m);

    const filtered = runBin([dir, "--rule", "route-and-page-conflict", "--fail-on", "info"]);
    assert.equal(filtered.status, 0);
  });

  it("accepts inline and space-separated option values together", () => {
    const dir = createTempProject({
      "app/page.tsx": "export default function Page() { return <img src='/x.png' alt='x' />; }\n",
      "audit=config.json": "{}",
    });
    const config = path.join(dir, "audit=config.json");
    const positional = path.join(dir, "nested=project");
    fs.mkdirSync(positional);

    const warnings = runBin([dir, "--format=json", "--fail-on=warn", "--config", config, "--rule=route-img-element"]);
    assert.equal(warnings.status, 1, warnings.stderr);
    const selected = JSON.parse(warnings.stdout) as { findings: Array<{ ruleId: string }> };
    assert.deepEqual(selected.findings.map((finding) => finding.ruleId), ["route-img-element"]);

    const ignored = runBin([dir, "-f=json", `-c=${config}`, "--rule", "route-img-element", "--ignore-rule=route-img-element"]);
    assert.equal(ignored.status, 0, ignored.stderr);
    const filtered = JSON.parse(ignored.stdout) as { findings: unknown[] };
    assert.deepEqual(filtered.findings, []);

    const longConfig = runBin([positional, `--config=${config}`, "--format", "json"]);
    assert.equal(longConfig.status, 0, longConfig.stderr);
  });

  it("rejects empty inline values and inline values on boolean flags", () => {
    for (const [flag, message] of [
      ["--format=", /Invalid format/],
      ["-f=", /Invalid format/],
      ["--fail-on=", /Invalid --fail-on level/],
      ["--config=", /Missing path after --config/],
      ["-c=", /Missing path after --config/],
      ["--rule=", /Missing rule ID after --rule/],
      ["--ignore-rule=", /Missing rule ID after --ignore-rule/],
      ["--help=value", /Unknown option: --help=value/],
    ] as const) {
      const result = runBin([flag]);
      assert.equal(result.status, 2, flag);
      assert.match(result.stderr, message);
    }
  });

  it("returns exit code 2 for missing directory or invalid flag", () => {
    const missing = runBin(["./definitely-does-not-exist-xyz-123"]);
    assert.equal(missing.status, 2);

    const badFlag = runBin(["--nope"]);
    assert.equal(badFlag.status, 2);
  });

  it("writes formatted reports to nested UTF-8 files instead of stdout", () => {
    const dir = createTempProject({
      "app/café/page.tsx": "export default function Page() { return <img src='/x.png' alt='x' />; }\n",
    });
    const cwd = createTempProject({});
    const report = "reports/nested/audit=résumé.txt";
    for (const [format, flags, expected] of [
      ["pretty", ["--output", report], /WARN\s/],
      ["json", ["-o", report], /"passed": false/],
      ["compact", [`--output=${report}`], /warn \[route-img-element\]/],
      ["github", [`-o=${report}`], /::warning file=/],
    ] as const) {
      const result = runBin([dir, "--fail-on=warn", `--format=${format}`, ...flags], cwd);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, "");
      const content = fs.readFileSync(path.join(cwd, report), "utf8");
      assert.match(content, expected);
      assert.ok(content.includes("app/café/page.tsx"));
      assert.ok(!content.startsWith("\uFEFF"));
      assert.ok(content.endsWith("\n"));
    }
  });

  it("overwrites stale output even when there are no annotations", () => {
    const dir = createTempProject({ "report.txt": "stale\n" });
    const written = runBin([dir, "-f", "github", "-o", "report.txt"], dir);
    assert.equal(written.status, 0, written.stderr);
    assert.equal(written.stdout, "");
    assert.equal(fs.readFileSync(path.join(dir, "report.txt"), "utf8"), "");
  });

  it("returns exit code 2 for missing or unwritable output paths", () => {
    const dir = createTempProject({});
    for (const flags of [["--output"], ["-o="], ["--output="], ["-o", "--quiet"]]) {
      const result = runBin(flags, dir);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /Missing path after --output/);
      assert.equal(result.stdout, "");
    }
    const file = path.join(dir, "not-a-directory");
    fs.writeFileSync(file, "");
    for (const outputPath of [dir, path.join(file, "report.txt")]) {
      const result = runBin([dir, "-o", outputPath]);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /output/i);
      assert.ok(result.stderr.includes(outputPath));
      assert.equal(result.stdout, "");
    }
  });

  it("writes one compact line per finding with no summary", () => {
    const dir = createTempProject({
      "app/page.tsx": "export default function Page() { return <img src='/x.png' alt='x' />; }\n",
    });
    const json = runBin([dir, "--format", "json"]);
    assert.equal(json.status, 0, json.stderr);
    const { findings } = JSON.parse(json.stdout) as {
      findings: Array<{
        file: string; line: number; column: number; severity: string; ruleId: string; message: string;
      }>;
    };
    assert.ok(findings.length > 1);
    const lines = findings.map((f) =>
      `${f.file}:${f.line}:${f.column} ${f.severity} [${f.ruleId}] ${f.message}\n`,
    );

    const compact = runBin([dir, "-f", "compact"]);
    assert.equal(compact.status, 0, compact.stderr);
    assert.equal(compact.stdout, lines.join(""));
  });

  it("writes nothing in compact mode when there are no findings", () => {
    const dir = createTempProject({});
    const compact = runBin([dir, "--format", "compact"]);
    assert.equal(compact.status, 0, compact.stderr);
    assert.equal(compact.stdout, "");
  });

  it("filters compact output with --quiet without changing the failure threshold", () => {
    const dir = createTempProject({
      "app/page.tsx": "export default function Page() { return <img src='/x.png' alt='x' />; }\n",
      "app/bad.tsx": "'use client';\nexport const metadata = { title: 'Oops' };\n",
    });

    const errorsOnly = runBin([dir, "--quiet", "--format", "compact"]);
    assert.equal(errorsOnly.status, 1, errorsOnly.stderr);
    assert.match(errorsOnly.stdout, /^app\/bad\.tsx:2:\d+ error \[client-metadata-export\] [^\r\n]+\n$/);

    const hiddenWarning = runBin([
      dir, "--rule", "route-img-element", "--quiet", "--fail-on", "warn", "--format", "compact",
    ]);
    assert.equal(hiddenWarning.status, 1, hiddenWarning.stderr);
    assert.equal(hiddenWarning.stdout, "");
  });

  it("creates a starter config with --init and refuses to overwrite an existing file", () => {
    const dir = createTempProject({});
    const configPath = path.join(dir, "app-router-audit.config.json");

    const created = runBin([dir, "--init"]);
    assert.equal(created.status, 0);
    assert.match(created.stdout, /Created .*app-router-audit\.config\.json/);
    assert.equal(fs.existsSync(configPath), true);

    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    assert.deepEqual(parsed, {
      ignore: [],
      rules: {},
      serverOnlyPackages: [],
      clientPackages: [],
      envExampleFiles: [],
      ignoreEnvNames: [],
    });

    const scanWithStarter = runBin([dir, "--format", "json"]);
    assert.equal(scanWithStarter.status, 0);

    const customContent = '{"rules":{"route-img-element":"off"}}\n';
    fs.writeFileSync(configPath, customContent, "utf8");

    const duplicate = runBin([dir, "--init"]);
    assert.equal(duplicate.status, 2);
    assert.match(duplicate.stderr, /already exists/);
    assert.equal(fs.readFileSync(configPath, "utf8"), customContent);
  });

  it("supports --quiet / -q to show only errors while preserving summary and --fail-on exit codes", () => {
    const dir = createTempProject({
      "app/page.tsx": "export default function Page() { return <img src='/x.png' alt='x' />; }\n",
      "app/bad.tsx": "'use client';\nexport const metadata = { title: 'Oops' };\nexport function Bad() { return null; }\n",
    });

    const prettyQuiet = runBin([dir, "--quiet", "--no-color"]);
    assert.equal(prettyQuiet.status, 1);
    assert.match(prettyQuiet.stdout, /client-metadata-export/);
    assert.doesNotMatch(prettyQuiet.stdout, /route-img-element/);
    assert.doesNotMatch(prettyQuiet.stdout, /route-missing-metadata/);
    assert.match(prettyQuiet.stdout, /1 warning/i);

    const ghQuiet = runBin([dir, "-q", "--format", "github"]);
    assert.equal(ghQuiet.status, 1);
    assert.match(ghQuiet.stdout, /^::error file=app\/bad\.tsx,/m);
    assert.doesNotMatch(ghQuiet.stdout, /^::warning /m);
    assert.doesNotMatch(ghQuiet.stdout, /^::notice /m);

    const warnOnly = createTempProject({
      "app/page.tsx": "export default function Page() { return <img src='/x.png' alt='x' />; }\n",
    });
    const warnQuietFail = runBin([warnOnly, "--quiet", "--fail-on", "warn", "--format", "github"]);
    assert.equal(warnQuietFail.status, 1);
    assert.equal(warnQuietFail.stdout.trim(), "");
  });
});
