export type Severity = "error" | "warn" | "info";

export type RuleCategory =
  | "boundary"
  | "security"
  | "config"
  | "routing"
  | "resilience"
  | "performance";

export interface Finding {
  ruleId: string;
  severity: Severity;
  category: RuleCategory;
  file: string; // POSIX relative path from project root
  line: number; // 1-based
  column: number; // 1-based
  message: string;
  hint: string;
  chain?: string[];
}

export interface DirectiveInfo {
  value: "use client" | "use server";
  line: number;
  column: number;
  isTopLevel: boolean;
}

export interface ImportInfo {
  specifier: string;
  line: number;
  column: number;
  isTypeOnly: boolean;
  isDynamic: boolean;
  isReexport: boolean;
  isWildcardReexport: boolean;
}

export interface ExportInfo {
  name: string;
  kind:
    | "const"
    | "let"
    | "var"
    | "function"
    | "async-function"
    | "async-arrow"
    | "class"
    | "enum"
    | "type"
    | "interface"
    | "default"
    | "unknown";
  line: number;
  column: number;
  isDefault?: boolean;
}

export interface EnvUsage {
  name: string;
  line: number;
  column: number;
}

export interface SuppressionMap {
  fileIgnores: Set<string>; // ruleId or "*"
  lineIgnores: Map<number, Set<string>>; // target 1-based line -> ruleIds or "*"
}

export interface ParsedFile {
  directives: DirectiveInfo[];
  topDirective: "use client" | "use server" | null;
  imports: ImportInfo[];
  exports: ExportInfo[];
  envUsages: EnvUsage[];
  imgLines: Array<{ line: number; column: number }>;
  hasClientSignals: boolean;
  hasAsyncDefaultExport: boolean;
  suppressions: SuppressionMap;
}

export interface ScannedFile {
  absPath: string;
  relPath: string; // POSIX style
  source: string;
  parsed: ParsedFile;
  resolvedImports: Array<{
    info: ImportInfo;
    targetRelPath: string | null; // null if external package or unresolved
  }>;
}

export interface RouteEntry {
  dirRelPath: string; // POSIX relative path to route dir
  pageFile: string | null;
  routeFile: string | null;
  layoutFile: string | null;
  loadingFile: string | null;
  errorFile: string | null;
  notFoundFile: string | null;
}

export interface ProjectContext {
  rootDir: string;
  appDirRelPath: string | null; // "app" or "src/app"
  files: Map<string, ScannedFile>;
  routes: Map<string, RouteEntry>;
  envExampleKeys: Set<string> | null; // null when no configured example file was read
  envExampleFile?: string; // matched entry from envExampleFiles
  clientReachableFrom: Map<string, string[]>; // targetRelPath -> shortest chain from a 'use client' file
  clientEntryFiles: Set<string>;
}

export interface RuleDefinition {
  id: string;
  defaultSeverity: Severity;
  category: RuleCategory;
  description: string;
  check: (ctx: ProjectContext, config: AuditConfig) => Finding[];
}

export interface AuditConfig {
  ignore: string[];
  rules: Record<string, Severity | "off">;
  serverOnlyPackages: string[];
  clientPackages: string[];
  envExampleFiles: string[];
  ignoreEnvNames: string[];
}

export interface ScanOptions {
  rootDir: string;
  configPath?: string;
  failOn?: "error" | "warn" | "info" | "none";
  onlyRules?: string[];
  ignoreRules?: string[];
}

export interface ScanSummary {
  filesScanned: number;
  routesFound: number;
  appDir: string | null;
  errors: number;
  warnings: number;
  infos: number;
  durationMs: number;
}

export interface ScanResult {
  rootDir: string;
  findings: Finding[];
  summary: ScanSummary;
  passed: boolean;
}
