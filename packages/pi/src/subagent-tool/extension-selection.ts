import {realpath, stat} from "node:fs/promises";
import {homedir} from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {
  DefaultPackageManager,
  getAgentDir,
  getPackageDir,
  hasTrustRequiringProjectResources,
  parseArgs,
  ProjectTrustStore,
  type ResolvedPaths,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {builtInExtensions as BuiltInExtensions} from "@earendil-works/pi-coding-agent/dist/extensions/index.js";
import type {AgentSettings} from "@reemus/harness-agency-core";

const RESOURCE_KEYS = ["extensions", "skills", "prompts", "themes"] as const;
type ResourceKey = (typeof RESOURCE_KEYS)[number];

const RESOURCE_FLAGS: Record<ResourceKey, string> = {
  extensions: "-e",
  skills: "--skill",
  prompts: "--prompt-template",
  themes: "--theme",
};

const REMOTE_SOURCE = /^(?:npm:|git:|github:|https?:|ssh:)/iu;
const UNSUPPORTED_REMOTE_EXCLUSION = /^(?:git:|github:|https?:|ssh:)/iu;

/**
 * Builds child resource arguments. Exclusions require discovery in the primary
 * environment and a pinned trust decision, without executing extensions.
 */
export async function resolveExtensionSelection(params: {
  cwd: string;
  agencyExtensionPath: string;
  selection: AgentSettings["extensions"];
  flags: readonly string[];
}): Promise<{argv: string[]; trustFlag?: string}> {
  const {cwd, agencyExtensionPath, selection, flags} = params;
  const filtered = (selection.exclude?.length ?? 0) > 0;
  const explicit =
    filtered ||
    selection.base === "none" ||
    (selection.include?.length ?? 0) > 0;
  if (!explicit) return {argv: []};

  assertNoExtensionFlags(flags);

  if (!filtered) {
    const extensionSources = new Set([agencyExtensionPath]);
    for (const source of selection.include ?? []) extensionSources.add(source);
    return {
      argv: [
        ...(selection.base === "none" ? ["--no-extensions"] : []),
        ...extensionSources.values().flatMap((source) => ["-e", source]),
      ],
    };
  }

  const agentDir = getAgentDir();
  const settingsManager = SettingsManager.create(cwd, agentDir, {
    projectTrusted: false,
  });
  let trusted: boolean | undefined;
  for (const flag of flags) {
    if (flag === "--approve" || flag === "-a") trusted = true;
    if (flag === "--no-approve" || flag === "-na") trusted = false;
  }
  trusted ??=
    new ProjectTrustStore(agentDir).get(cwd) ??
    (hasTrustRequiringProjectResources(cwd)
      ? settingsManager.getDefaultProjectTrust() === "always"
      : true);
  settingsManager.setProjectTrusted(trusted);
  await settingsManager.reload();

  // The inventory is private. A file URL bypasses package exports and Pi's
  // extension-loader aliases without invoking any extension factories.
  const {builtInExtensions} = (await import(
    pathToFileURL(path.join(getPackageDir(), "dist", "extensions", "index.js"))
      .href
  )) as {builtInExtensions: typeof BuiltInExtensions};
  const manager = new DefaultPackageManager({
    cwd,
    agentDir,
    settingsManager,
    builtinExtensions: builtInExtensions.flatMap((extension) =>
      typeof extension !== "function" && extension.builtin
        ? [extension.name]
        : [],
    ),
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
  const selected = await selectResourcePaths(candidates, blocked);
  const agencyPath = await canonicalPath(agencyExtensionPath);
  selected.extensions = selected.extensions.filter(
    (extension) => extension !== agencyPath,
  );

  return {
    argv: [
      "--no-extensions",
      ...(filtersCompanionResources
        ? ["--no-skills", "--no-prompt-templates", "--no-themes"]
        : []),
      "-e",
      agencyPath,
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
): Promise<Record<ResourceKey, ReadonlySet<string>>> {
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
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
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

async function selectResourcePaths(
  candidates: ResolvedPaths,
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

function assertNoExtensionFlags(flags: readonly string[]) {
  if (
    flags.some(
      (flag) =>
        ["-e", "--extension", "-ne", "--no-extensions"].includes(flag) ||
        flag.startsWith("--extension="),
    )
  ) {
    throw new TypeError(
      "Configure child extensions through extensions, not extension CLI flags, when selecting resources.",
    );
  }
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
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return file;
    throw error;
  }
}
