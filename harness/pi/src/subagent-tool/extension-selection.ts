import {realpath, stat} from "node:fs/promises";
import {homedir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {
  DefaultPackageManager,
  getAgentDir,
  parseArgs,
  type ResolvedPaths,
  type ResolvedResource,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {isNodeSystemError} from "@reemus/harness-agency-core/utils/errors";
import {readJsonFileIfExists} from "@reemus/harness-agency-core/utils/filesystem";
import {isRecord} from "@reemus/harness-agency-core/utils/guards";
import type {AgentSettings} from "../config.js";
import {AGENCY_PACKAGE_NAME} from "../constants.js";
import {trustOverride} from "../project-trust.js";
import {
  assertNoExtensionFlags,
  type ExtensionArgs,
  extensionArgsWithoutExclusions,
  type ExtensionSelectionParams,
  needsDiscovery,
} from "./extension-args.js";

const RESOURCE_KEYS = ["extensions", "skills", "prompts", "themes"] as const;
type ResourceKey = (typeof RESOURCE_KEYS)[number];

const RESOURCE_FLAGS: Record<ResourceKey, string> = {
  extensions: "-e",
  skills: "--skill",
  prompts: "--prompt-template",
  themes: "--theme",
};

// [UNTIL] Pi exports the names of its built-in extensions. These are the ones
// its settings documentation lists. Discovery reports a built-in only when it
// is named here, so a child with exclusions loads no built-in this list lacks.
export const BUILTIN_EXTENSIONS = [
  "llama.cpp",
  "codemode",
  "tool-search",
  "mcp",
];

const REMOTE_SOURCE = /^(?:npm:|git:|github:|https?:|ssh:)/iu;
const UNSUPPORTED_REMOTE_EXCLUSION = /^(?:git:|github:|https?:|ssh:)/iu;

/**
 * Builds child resource arguments. Leaving extensions out requires discovery in
 * the primary environment and a pinned trust decision, without executing
 * extensions. The rest keep the order Pi gives them. The child loads
 * `agencyExtensionPath` in the installed Agency's place, and no other Agency. A
 * trust flag in `flags` replaces `projectTrusted`.
 */
export async function resolveExtensionSelection(
  params: ExtensionSelectionParams,
): Promise<ExtensionArgs> {
  const {cwd, agencyExtensionPath, selection, flags, projectTrusted} = params;
  if (!needsDiscovery(params)) {
    return extensionArgsWithoutExclusions(params);
  }

  assertNoExtensionFlags(flags);

  const agentDir = getAgentDir();
  const trusted = trustOverride(flags) ?? projectTrusted;
  const settingsManager = SettingsManager.create(cwd, agentDir, {
    projectTrusted: trusted,
  });

  const manager = new DefaultPackageManager({
    cwd,
    agentDir,
    settingsManager,
    builtinExtensions: BUILTIN_EXTENSIONS,
  });
  const offline = flags.includes("--offline");
  if (
    offline &&
    (selection.include ?? []).some((source) =>
      REMOTE_SOURCE.test(source.trim()),
    )
  ) {
    throw new TypeError(
      "Remote extension includes cannot be combined with exclusions in offline mode.",
    );
  }

  // Respect the child's offline flag without mutating the primary environment.
  const onMissing = offline ? async () => "skip" as const : undefined;
  const [discovered, included] = await Promise.all([
    manager.resolve(onMissing),
    manager.resolveExtensionSources(selection.include ?? [], {temporary: true}),
  ]);
  const allCandidates = mergeResolvedPaths(included, discovered);
  const blocked = await resolveBlockedPaths(
    manager,
    cwd,
    selection.exclude ?? [],
    allCandidates,
  );
  const filtersCompanionResources = RESOURCE_KEYS.slice(1).some(
    (key) => blocked[key].size > 0,
  );

  if (filtersCompanionResources) assertNoExplicitResourceFlags(flags);

  const candidates = filtersCompanionResources
    ? selectCandidates(discovered, included, selection, flags)
    : {
        extensions: [
          ...included.extensions,
          ...(selection.base === "none" ? [] : discovered.extensions),
        ],
        skills: included.skills,
        prompts: included.prompts,
        themes: included.themes,
      };
  const agencyPath = await canonicalPath(agencyExtensionPath);
  // An exclusion never removes the child's Agency.
  blocked.extensions.delete(agencyPath);
  const selected = await selectResourcePaths(
    {
      ...candidates,
      extensions: await placeAgency(
        candidates.extensions,
        agencyPath,
        included.extensions.length,
      ),
    },
    blocked,
  );

  return {
    argv: [
      "--no-extensions",
      ...(filtersCompanionResources
        ? ["--no-skills", "--no-prompt-templates", "--no-themes"]
        : []),
      ...RESOURCE_KEYS.flatMap((key) =>
        selected[key].flatMap((resourcePath) => [
          RESOURCE_FLAGS[key],
          resourcePath,
        ]),
      ),
    ],
    trustFlag: trusted ? "--approve" : "--no-approve",
  };
}

function selectCandidates(
  discovered: ResolvedPaths,
  included: ResolvedPaths,
  selection: AgentSettings["extensions"],
  flags: readonly string[],
): ResolvedPaths {
  const parsedFlags = parseArgs([...flags]);
  return {
    extensions: [
      ...included.extensions,
      ...(selection.base === "none" ? [] : discovered.extensions),
    ],
    skills: [
      ...included.skills,
      ...(parsedFlags.noSkills ? [] : discovered.skills),
    ],
    prompts: [
      ...included.prompts,
      ...(parsedFlags.noPromptTemplates ? [] : discovered.prompts),
    ],
    themes: [
      ...included.themes,
      ...(parsedFlags.noThemes ? [] : discovered.themes),
    ],
  };
}

async function resolveBlockedPaths(
  manager: DefaultPackageManager,
  cwd: string,
  exclude: readonly string[],
  candidates: ResolvedPaths,
): Promise<Record<ResourceKey, Set<string>>> {
  const npmPackages = new Set<string>();
  const localSources: string[] = [];
  const localPackageRoots = new Set<string>();

  for (const rawSource of exclude) {
    const source = rawSource.trim();
    const npmPackage = npmPackageName(source);
    if (npmPackage) {
      npmPackages.add(npmPackage);
      continue;
    }
    if (UNSUPPORTED_REMOTE_EXCLUSION.test(source)) {
      throw new TypeError(
        `Unsupported extension exclusion source "${rawSource}". Use a builtin: identifier, npm: source, or local path.`,
      );
    }
    localSources.push(source);
    if (source.startsWith("builtin:")) continue;
    const localPath = resolveLocalSourcePath(cwd, source);
    try {
      if ((await stat(localPath)).isDirectory()) {
        localPackageRoots.add(await canonicalPath(localPath));
      }
    } catch (error) {
      if (!(isNodeSystemError(error) && error.code === "ENOENT")) throw error;
    }
  }

  const blocked = createResourceSets();
  const localResources = await manager.resolveExtensionSources(localSources, {
    temporary: true,
  });
  for (const key of RESOURCE_KEYS) {
    for (const resource of localResources[key]) {
      blocked[key].add(await canonicalPath(resource.path));
    }
  }

  for (const key of RESOURCE_KEYS) {
    for (const resource of candidates[key]) {
      const sourcePackage = npmPackageName(resource.metadata.source);
      const packageRoot = resource.metadata.baseDir
        ? await canonicalPath(resource.metadata.baseDir)
        : undefined;
      if (
        (sourcePackage && npmPackages.has(sourcePackage)) ||
        (packageRoot && localPackageRoots.has(packageRoot))
      ) {
        blocked[key].add(await canonicalPath(resource.path));
      }
    }
  }

  return blocked;
}

type Candidate = Pick<ResolvedResource, "path" | "enabled">;

/**
 * Puts the child's Agency in the place of the first enabled one, and drops the
 * rest. With none enabled it goes after the included extensions, which Pi loads
 * before an Agency it discovers.
 */
async function placeAgency(
  extensions: readonly ResolvedResource[],
  agencyPath: string,
  includedCount: number,
): Promise<Candidate[]> {
  const others: Candidate[] = [];
  let place: number | undefined;
  for (const extension of extensions) {
    const extensionPath = await canonicalPath(extension.path);
    const isAgency =
      extensionPath === agencyPath ||
      (await isInstalledAgency(extension, extensionPath));
    if (!isAgency) others.push(extension);
    else if (extension.enabled) place ??= others.length;
  }
  return others.toSpliced(place ?? includedCount, 0, {
    path: agencyPath,
    enabled: true,
  });
}

/**
 * Whether an extension comes from a copy of the Agency package. Pi gives no
 * package root for an extension configured by its file, and Agency's entry
 * files sit one folder below its root. A manifest that Pi loads but this cannot
 * read, such as one with a byte order mark, is not Agency's.
 */
async function isInstalledAgency(
  extension: ResolvedResource,
  extensionPath: string,
): Promise<boolean> {
  if (extension.metadata.source === "builtin") return false;
  const packageRoot =
    extension.metadata.packageRoot ?? path.resolve(extensionPath, "../..");
  const manifest = await readJsonFileIfExists(
    path.join(packageRoot, "package.json"),
  ).catch(() => null);
  return isRecord(manifest) && manifest.name === AGENCY_PACKAGE_NAME;
}

async function selectResourcePaths(
  candidates: Record<ResourceKey, readonly Candidate[]>,
  blocked: Record<ResourceKey, ReadonlySet<string>>,
): Promise<Record<ResourceKey, string[]>> {
  const selected: Record<ResourceKey, string[]> = {
    extensions: [],
    skills: [],
    prompts: [],
    themes: [],
  };

  for (const key of RESOURCE_KEYS) {
    const seen = new Set<string>();
    for (const resource of candidates[key]) {
      if (!resource.enabled) continue;
      const resourcePath = await canonicalPath(resource.path);
      if (blocked[key].has(resourcePath) || seen.has(resourcePath)) continue;
      seen.add(resourcePath);
      selected[key].push(resourcePath);
    }
  }

  return selected;
}

function mergeResolvedPaths(
  first: ResolvedPaths,
  second: ResolvedPaths,
): ResolvedPaths {
  return {
    extensions: [...first.extensions, ...second.extensions],
    skills: [...first.skills, ...second.skills],
    prompts: [...first.prompts, ...second.prompts],
    themes: [...first.themes, ...second.themes],
  };
}

function createResourceSets(): Record<ResourceKey, Set<string>> {
  return {
    extensions: new Set(),
    skills: new Set(),
    prompts: new Set(),
    themes: new Set(),
  };
}

function resolveLocalSourcePath(cwd: string, source: string): string {
  if (source.startsWith("file:")) return fileURLToPath(source);
  if (source === "~") return homedir();
  if (source.startsWith("~/")) return path.join(homedir(), source.slice(2));
  return path.resolve(cwd, source);
}

function npmPackageName(source: string): string | undefined {
  if (!source.startsWith("npm:")) return;
  const spec = source.slice("npm:".length).trim();
  const match = spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@.+)?$/u);
  return match?.[1];
}

function assertNoExplicitResourceFlags(flags: readonly string[]) {
  const conflicting = flags.find(
    (flag) =>
      ["--skill", "--prompt-template", "--theme"].includes(flag) ||
      flag.startsWith("--skill=") ||
      flag.startsWith("--prompt-template=") ||
      flag.startsWith("--theme="),
  );
  if (!conflicting) return;

  throw new TypeError(
    `Resource flag "${conflicting}" cannot be combined with extension exclusions because it bypasses package filtering.`,
  );
}

async function canonicalPath(file: string): Promise<string> {
  if (file.startsWith("builtin:")) return file;
  try {
    return await realpath(file);
  } catch (error) {
    if (isNodeSystemError(error) && error.code === "ENOENT") return file;
    throw error;
  }
}
