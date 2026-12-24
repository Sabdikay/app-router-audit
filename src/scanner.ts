import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { parseSourceFile } from "./lexer.js";
import { loadTsPathAliases, resolveImportToFile } from "./resolver.js";
import { ALL_RULES } from "./rules/index.js";
import type {
  AuditConfig,
  Finding,
  ProjectContext,
  RouteEntry,
  ScanOptions,
  ScanResult,
  ScannedFile,
  Severity,
} from "./types.js";

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

function isNextBuildOutputDir(dirPath: string): boolean {
  try {
    return (
      fs.existsSync(path.join(dirPath, "BUILD_ID")) &&
      fs.existsSync(path.join(dirPath, "server")) &&
      fs.existsSync(path.join(dirPath, "static"))
    );
  } catch {
    return false;
  }
}

function loadGitignoredRelPaths(rootDir: string): Set<string> {
  const ignored = new Set<string>();
  const gitignorePath = path.join(rootDir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) return ignored;
  try {
    const content = fs.readFileSync(gitignorePath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      let line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith("!")) continue;
      // Only handle simple directory/path entries without glob wildcards
      if (/[*?[\]]/.test(line)) continue;
      line = line.replace(/^\/+/, "").replace(/\/+$/, "");
      if (!line || line.includes("..")) continue;
      ignored.add(toPosix(line));
    }
  } catch {
    return ignored;
  }
  return ignored;
}

function isGitignored(relPosix: string, gitignored: Set<string>): boolean {
  if (gitignored.has(relPosix)) return true;
  const base = path.posix.basename(relPosix);
  if (gitignored.has(base)) return true;
  return false;
}

function walkSourceFiles(
  dir: string,
  rootDir: string,
  ignoreDirs: Set<string>,
  gitignored: Set<string>,
  out: string[],
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPosix = toPosix(path.relative(rootDir, fullPath));

    if (entry.isDirectory()) {
      if (ignoreDirs.has(entry.name)) continue;
      if (isGitignored(relPosix, gitignored)) continue;
      if (isNextBuildOutputDir(fullPath)) continue;
      walkSourceFiles(fullPath, rootDir, ignoreDirs, gitignored, out);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name);
    if (!SOURCE_EXTENSIONS.has(ext)) continue;
    if (entry.name.endsWith(".d.ts")) continue;
    if (/\.min\.(?:m|c)?js$/.test(entry.name)) continue;
    if (isGitignored(relPosix, gitignored)) continue;
    out.push(fullPath);
  }
}

function detectAppDir(rootDir: string): string | null {
  if (fs.existsSync(path.join(rootDir, "src", "app"))) return "src/app";
  if (fs.existsSync(path.join(rootDir, "app"))) return "app";
  return null;
}

function loadEnvExampleKeys(rootDir: string, filenames: string[]): { filename: string; keys: Set<string> } | null {
  for (const name of filenames) {
    const fullPath = path.join(rootDir, name);
    if (!fs.existsSync(fullPath)) continue;
    try {
      const content = fs.readFileSync(fullPath, "utf8");
      const keys = new Set<string>();
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const match = /^(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=/.exec(line);
        if (match) keys.add(match[1]!);
      }
      return { filename: name, keys };
    } catch {
      continue;
    }
  }
  return null;
}

function buildRoutes(files: Map<string, ScannedFile>, appDirRelPath: string | null): Map<string, RouteEntry> {
  const routes = new Map<string, RouteEntry>();
  if (!appDirRelPath) return routes;

  const prefix = `${appDirRelPath}/`;

  for (const [relPath] of files) {
    if (!relPath.startsWith(prefix)) continue;
    const { dir: dirRelPath, name: stem } = path.posix.parse(relPath);
    if (!["page", "route", "layout", "loading", "error", "not-found"].includes(stem)) continue;

    let entry = routes.get(dirRelPath);
    if (!entry) {
      entry = {
        dirRelPath,
        pageFile: null,
        routeFile: null,
        layoutFile: null,
        loadingFile: null,
        errorFile: null,
        notFoundFile: null,
      };
      routes.set(dirRelPath, entry);
    }

    if (stem === "page") entry.pageFile = relPath;
    if (stem === "route") entry.routeFile = relPath;
    if (stem === "layout") entry.layoutFile = relPath;
    if (stem === "loading") entry.loadingFile = relPath;
    if (stem === "error") entry.errorFile = relPath;
    if (stem === "not-found") entry.notFoundFile = relPath;
  }

  return routes;
}

function buildClientReachability(files: Map<string, ScannedFile>): {
  clientEntryFiles: Set<string>;
  clientReachableFrom: Map<string, string[]>;
} {
  const clientEntryFiles = new Set<string>();
  const clientReachableFrom = new Map<string, string[]>();
  const queue: Array<{ relPath: string; chain: string[] }> = [];

  for (const [relPath, file] of files) {
    if (file.parsed.topDirective === "use client") {
      clientEntryFiles.add(relPath);
      const chain = [relPath];
      clientReachableFrom.set(relPath, chain);
      queue.push({ relPath, chain });
    }
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head++]!;
    const scanned = files.get(current.relPath);
    if (!scanned) continue;

    for (const imp of scanned.resolvedImports) {
      if (imp.info.isTypeOnly) continue;
      if (!imp.targetRelPath) continue;
      // Do not cross through a 'use server' module — Next.js replaces it with RPC stubs
      const targetFile = files.get(imp.targetRelPath);
      if (!targetFile || targetFile.parsed.topDirective === "use server") continue;
      if (clientReachableFrom.has(imp.targetRelPath)) continue;

      const nextChain = [...current.chain, imp.targetRelPath];
      clientReachableFrom.set(imp.targetRelPath, nextChain);
      queue.push({ relPath: imp.targetRelPath, chain: nextChain });
    }
  }

  return { clientEntryFiles, clientReachableFrom };
}

function isSuppressed(finding: Finding, files: Map<string, ScannedFile>): boolean {
  const scanned = files.get(finding.file);
  if (!scanned) return false;
  const { fileIgnores, lineIgnores } = scanned.parsed.suppressions;
  if (fileIgnores.has("*") || fileIgnores.has(finding.ruleId)) return true;
  const lineSet = lineIgnores.get(finding.line);
  if (lineSet && (lineSet.has("*") || lineSet.has(finding.ruleId))) return true;
  return false;
}

const SEVERITY_RANK: Record<Severity, number> = {
  error: 3,
  warn: 2,
  info: 1,
};

export function createProjectContext(rootDir: string, config: AuditConfig): ProjectContext {
  const resolvedRoot = path.resolve(rootDir);
  const ignoreDirs = new Set(config.ignore);
  const gitignored = loadGitignoredRelPaths(resolvedRoot);
  const absPaths: string[] = [];
  walkSourceFiles(resolvedRoot, resolvedRoot, ignoreDirs, gitignored, absPaths);

  const absToRel = new Map<string, string>();
  const fileSet = new Set<string>();
  for (const absPath of absPaths) {
    const norm = path.normalize(absPath);
    fileSet.add(norm);
    absToRel.set(norm, toPosix(path.relative(resolvedRoot, norm)));
  }

  const aliases = loadTsPathAliases(resolvedRoot);
  const files = new Map<string, ScannedFile>();

  for (const absPath of fileSet) {
    const source = fs.readFileSync(absPath, "utf8");
    const parsed = parseSourceFile(source);
    const relPath = absToRel.get(absPath)!;
    const resolvedImports = parsed.imports.map((info) => {
      const targetAbs = info.isTypeOnly
        ? null
        : resolveImportToFile(info.specifier, absPath, aliases, fileSet);
      return {
        info,
        targetRelPath: targetAbs ? (absToRel.get(targetAbs) ?? null) : null,
      };
    });
    files.set(relPath, { absPath, relPath, source, parsed, resolvedImports });
  }

  const appDirRelPath = detectAppDir(resolvedRoot);
  const routes = buildRoutes(files, appDirRelPath);
  const envExample = loadEnvExampleKeys(resolvedRoot, config.envExampleFiles);
  const { clientEntryFiles, clientReachableFrom } = buildClientReachability(files);

  return {
    rootDir: resolvedRoot,
    appDirRelPath,
    files,
    routes,
    envExampleKeys: envExample?.keys ?? null,
    envExampleFile: envExample?.filename,
    clientReachableFrom,
    clientEntryFiles,
  };
}

export function scanProject(options: ScanOptions): ScanResult {
  const start = performance.now();
  const rootDir = path.resolve(options.rootDir);
  const config = loadConfig(rootDir, options.configPath);
  const ctx = createProjectContext(rootDir, config);

  const onlySet = options.onlyRules && options.onlyRules.length > 0 ? new Set(options.onlyRules) : null;
  const ignoreSet = new Set(options.ignoreRules ?? []);

  const rawFindings: Finding[] = [];
  for (const rule of ALL_RULES) {
    if (onlySet && !onlySet.has(rule.id)) continue;
    if (ignoreSet.has(rule.id)) continue;

    const configured = config.rules[rule.id];
    if (configured === "off") continue;
    const severity = configured ?? rule.defaultSeverity;

    const ruleFindings = rule.check(ctx, config);
    for (const finding of ruleFindings) {
      const adjusted: Finding = { ...finding, severity };
      if (!isSuppressed(adjusted, ctx.files)) {
        rawFindings.push(adjusted);
      }
    }
  }

  rawFindings.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sevDiff !== 0) return sevDiff;
    const fileDiff = a.file.localeCompare(b.file);
    if (fileDiff !== 0) return fileDiff;
    return a.line - b.line;
  });

  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const f of rawFindings) {
    if (f.severity === "error") errors++;
    else if (f.severity === "warn") warnings++;
    else infos++;
  }

  const failOn = options.failOn ?? "error";
  let passed = true;
  if (failOn === "error") passed = errors === 0;
  else if (failOn === "warn") passed = errors === 0 && warnings === 0;
  else if (failOn === "info") passed = errors === 0 && warnings === 0 && infos === 0;

  return {
    rootDir,
    findings: rawFindings,
    summary: {
      filesScanned: ctx.files.size,
      routesFound: ctx.routes.size,
      appDir: ctx.appDirRelPath,
      errors,
      warnings,
      infos,
      durationMs: Math.round((performance.now() - start) * 100) / 100,
    },
    passed,
  };
}
