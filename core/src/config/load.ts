import {readdir, readFile} from "node:fs/promises";
import path from "node:path";
import {filterAsync, mapValues, pick, sortBy} from "es-toolkit";
import {parse as parseYaml} from "yaml";
import {z} from "zod";
import {errorMessage} from "../utils/errors.js";
import {pathExists} from "../utils/filesystem.js";
import {isRecord} from "../utils/guards.js";
import {unindent} from "../utils/text.js";
import {globalAgencyDir, projectAgencyDir} from "./dirs.js";
import {
  type AgencyConfig,
  type AgencyConfigDir,
  type AgencyConfigScope,
  type AgencySettings,
  type Agent,
  HARNESS_IDS,
  type HarnessSchemas,
  type InvalidAgent,
  SHARED_ROOT_DEFAULTS,
  SharedAgentSettingsSchema,
  SharedRootSettingsSchema,
} from "./types.js";

const SETTINGS_FILENAMES = ["settings.yaml", "settings.yml"] as const;
const AGENT_DEF_EXT = ".md";

type AgentPrompt = Pick<Agent, "id" | "path" | "scope" | "promptTemplate">;
type InvalidAgentPrompt = Pick<
  InvalidAgent,
  "id" | "path" | "scope" | "reason"
>;
type LoadableAgentPrompt = AgentPrompt | InvalidAgentPrompt;

/** Settings as a file writes them, harness keys still prefixed. */
type RawSettings = Readonly<Record<string, unknown>>;

type ScopedSettings = {
  scope: AgencyConfigScope;
  path: string;
  settings: RawSettings;
  agents: Readonly<Record<string, unknown>>;
};

type AgentSettingsSource = {
  scope: AgencyConfigScope;
  path: string;
  value: unknown;
};

/**
 * Loads merged global/project Agency settings, agents, and template paths, as
 * one harness sees them. It reads the project's folder only when the harness
 * says the project is trusted.
 */
export async function loadAgencyConfig<A extends z.ZodRawShape>(options: {
  cwd: string;
  harness: HarnessSchemas<A>;
  projectTrusted: boolean;
  globalDir?: string;
}): Promise<AgencyConfig<z.infer<z.ZodObject<A>>>> {
  const harness = harnessKeys(options.harness);
  const global = configDirAt("global", options.globalDir ?? globalAgencyDir());
  const project = configDirAt("project", projectAgencyDir(options.cwd));
  const dirs = options.projectTrusted ? [global, project] : [global];
  const untrustedProjectDir =
    !options.projectTrusted && (await pathExists(project.path))
      ? project.path
      : undefined;

  const [settingsByScope, loadedPrompts] = await Promise.all([
    loadAgencySettings(dirs, harness),
    loadAgentPrompts(dirs),
  ]);
  const rootSettings = mergeAgencySettings(settingsByScope);
  const settings = resolveRootSettings(rootSettings, harness);
  const loadedAgents = buildAgents<z.infer<z.ZodObject<A>>>(
    settingsByScope,
    loadedPrompts.prompts,
    rootSettings,
    harness,
  );
  const disabledAgentIds = new Set(settings.disableAgents);
  const isAgentEnabled = ({id}: {id: string}) => !disabledAgentIds.has(id);
  const isOurs = ({id}: {id: string}) => !loadedAgents.otherHarnessIds.has(id);

  return {
    dirs,
    untrustedProjectDir,
    settings,
    agents: loadedAgents.agents.filter(isAgentEnabled),
    disabledAgents: loadedAgents.agents.filter(
      (agent) => !isAgentEnabled(agent),
    ),
    invalidAgents: loadedAgents.invalidAgents.filter(isAgentEnabled),
    agentOverrides: loadedPrompts.agentOverrides.filter(
      (override) => isAgentEnabled(override) && isOurs(override),
    ),
  };
}

function configDirAt(scope: AgencyConfigScope, dir: string): AgencyConfigDir {
  return {
    scope,
    path: dir,
    agentsPath: path.join(dir, "agents"),
    templatesPath: path.join(dir, "templates"),
  };
}

// ── Harness Keys ─────────

/** One harness's settings keys as `settings.yaml` writes them. */
type HarnessKeys = {
  id: string;
  /** `<id>.`, which starts each of this harness's keys. */
  prefix: string;
  /** The prefixes of the other harnesses, whose keys this one skips. */
  otherPrefixes: readonly string[];
  /** The agent keys the root may also set, as the file writes them. */
  rootDefaults: readonly string[];
  RootSchema: z.ZodType<Record<string, unknown>>;
  AgentSchema: z.ZodType<Record<string, unknown>>;
};

/**
 * Builds the strict schemas that check a file's keys as written. A harness key
 * without its prefix is therefore an unknown key, never a harness key.
 */
function harnessKeys(harness: {
  id: string;
  agent: z.ZodRawShape;
  rootDefaults: readonly string[];
}): HarnessKeys {
  const prefix = `${harness.id}.`;
  const prefixed = (shape: z.ZodRawShape) =>
    Object.fromEntries(
      Object.entries(shape).map(([key, schema]) => [`${prefix}${key}`, schema]),
    );

  return {
    id: harness.id,
    prefix,
    otherPrefixes: HARNESS_IDS.filter((id) => id !== harness.id).map(
      (id) => `${id}.`,
    ),
    rootDefaults: [
      ...SHARED_ROOT_DEFAULTS,
      ...harness.rootDefaults.map((key) => `${prefix}${key}`),
    ],
    RootSchema: z.strictObject({
      ...SharedRootSettingsSchema.shape,
      [`${prefix}defaultAgent`]: SharedRootSettingsSchema.shape.defaultAgent,
      // A default is the root's to leave out, even where an agent needs the key.
      ...mapValues(
        pick(SharedAgentSettingsSchema.shape, SHARED_ROOT_DEFAULTS),
        (schema) => z.optional(schema),
      ),
      ...prefixed(
        mapValues(pick(harness.agent, harness.rootDefaults), (schema) =>
          z.optional(schema),
        ),
      ),
      agents: z.record(z.string(), z.unknown()).optional(),
    }),
    AgentSchema: z.strictObject({
      ...SharedAgentSettingsSchema.shape,
      ...prefixed(harness.agent),
    }),
  };
}

/** Drops the keys that belong to another harness, which only it validates. */
function withoutOtherHarnessKeys(value: unknown, harness: HarnessKeys) {
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).filter(
      ([key]) =>
        !harness.otherPrefixes.some((prefix) => key.startsWith(prefix)),
    ),
  );
}

function withoutOwnPrefix(
  settings: Readonly<Record<string, unknown>>,
  harness: HarnessKeys,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [
      key.startsWith(harness.prefix) ? key.slice(harness.prefix.length) : key,
      value,
    ]),
  );
}

// ── Settings Files ─────────

async function loadAgencySettings(
  configDirs: AgencyConfig["dirs"],
  harness: HarnessKeys,
): Promise<readonly ScopedSettings[]> {
  const loaded = await Promise.all(
    configDirs.map((dir) => loadAgencySettingsInDir(dir, harness)),
  );
  return loaded.filter((settings) => settings !== undefined);
}

async function loadAgencySettingsInDir(
  configDir: AgencyConfigDir,
  harness: HarnessKeys,
): Promise<ScopedSettings | undefined> {
  const settingsPaths = SETTINGS_FILENAMES.map((filename) =>
    path.join(configDir.path, filename),
  );
  const [settingsPath] = await filterAsync(settingsPaths, pathExists);
  if (!settingsPath) return;

  try {
    const source = await readFile(settingsPath, "utf8");
    const yaml: unknown = parseYaml(source) ?? {};
    const written = withoutOtherHarnessKeys(yaml, harness);
    const {agents, ...settings} = harness.RootSchema.parse(written);
    return {
      scope: configDir.scope,
      path: settingsPath,
      // Only the keys the file wrote, and each agent default as written. The
      // parse above only checked a default. The agent's schema parses the
      // written value after the merge, so its own output is never its input,
      // and a schema default replaces no value another file wrote.
      settings: isRecord(written)
        ? {
            ...pick(settings, Object.keys(written)),
            ...pick(written, harness.rootDefaults),
          }
        : settings,
      agents: isRecord(agents) ? agents : {},
    };
  } catch (cause) {
    if (cause instanceof z.ZodError) {
      const pretty = z.prettifyError(cause);
      throw new TypeError(
        `Invalid Agency settings in ${settingsPath}:\n\n${pretty}`,
        {cause},
      );
    }

    const msg = errorMessage(cause);
    throw new SyntaxError(
      `Invalid Agency settings YAML in ${settingsPath}: ${msg}`,
      {cause},
    );
  }
}

function mergeAgencySettings(
  settingsByScope: readonly ScopedSettings[],
): RawSettings {
  const merged: Record<string, unknown> = {};
  for (const {settings} of settingsByScope) {
    Object.assign(merged, settings);
  }
  return merged;
}

/**
 * `<harness>.defaultAgent` replaces `defaultAgent` whenever a file sets it, so
 * a null there means no default agent in this harness.
 */
function resolveRootSettings(
  merged: RawSettings,
  harness: HarnessKeys,
): AgencySettings {
  const settings = SharedRootSettingsSchema.parse(merged);

  const ownDefaultAgent = `${harness.prefix}defaultAgent`;
  if (ownDefaultAgent in merged) {
    settings.defaultAgent = SharedRootSettingsSchema.shape.defaultAgent.parse(
      merged[ownDefaultAgent],
    );
  }

  return settings;
}

// ── Agents ─────────

function buildAgents<S>(
  settingsByScope: readonly ScopedSettings[],
  prompts: ReadonlyMap<string, LoadableAgentPrompt>,
  rootSettings: RawSettings,
  harness: HarnessKeys,
): Pick<AgencyConfig<S>, "agents" | "invalidAgents"> & {
  /** The agents that other harnesses run and this one does not. */
  otherHarnessIds: ReadonlySet<string>;
} {
  const settings = collectAgentSettings(settingsByScope);
  const ids = new Set([...settings.keys(), ...prompts.keys()]);
  const agents: Agent<S>[] = [];
  const invalidAgents: InvalidAgent[] = [];
  const otherHarnessIds = new Set<string>();

  for (const id of ids) {
    const prompt = prompts.get(id);
    const scopedSettings = settings.get(id);
    const merged = scopedSettings && mergeAgentSettings(scopedSettings);

    // An agent for other harnesses is absent here, not invalid.
    if (excludesHarness(merged, harness)) {
      otherHarnessIds.add(id);
      continue;
    }

    if (!prompt) {
      const source = scopedSettings!.at(-1)!;
      invalidAgents.push({
        id,
        path: source.path,
        scope: source.scope,
        reason: `No agent prompt found for settings entry "${id}" in ${source.path}`,
      });
      continue;
    }

    if ("reason" in prompt) {
      invalidAgents.push(prompt);
      continue;
    }

    if (!scopedSettings) {
      invalidAgents.push({
        id,
        path: prompt.path,
        scope: prompt.scope,
        reason: `No agent settings found for prompt: ${prompt.path}`,
      });
      continue;
    }

    const settingsResult = parseAgentSettings<S>(
      id,
      merged,
      scopedSettings.at(-1)!,
      rootSettings,
      harness,
    );
    if (!settingsResult.ok) {
      invalidAgents.push(settingsResult.agent);
      continue;
    }

    agents.push({...prompt, settings: settingsResult.settings});
  }

  return {
    agents: sortBy(agents, ["id"]),
    invalidAgents: sortBy(invalidAgents, ["id"]),
    otherHarnessIds,
  };
}

function collectAgentSettings(
  settingsByScope: readonly ScopedSettings[],
): ReadonlyMap<string, readonly AgentSettingsSource[]> {
  const byId = new Map<string, AgentSettingsSource[]>();

  for (const settings of settingsByScope) {
    for (const [id, value] of Object.entries(settings.agents)) {
      const sources = byId.get(id) ?? [];
      sources.push({scope: settings.scope, path: settings.path, value});
      byId.set(id, sources);
    }
  }

  return byId;
}

/** Shallow-merges an agent's entries, a later scope replacing whole values. */
function mergeAgentSettings(sources: readonly AgentSettingsSource[]): unknown {
  let merged: unknown = {};

  for (const source of sources) {
    if (!isRecord(merged) || !isRecord(source.value)) {
      merged = source.value;
      continue;
    }
    merged = {...merged, ...source.value};
  }

  return merged;
}

const HarnessesSchema = SharedAgentSettingsSchema.shape.harnesses.unwrap();

function excludesHarness(merged: unknown, harness: HarnessKeys): boolean {
  if (!isRecord(merged)) return false;

  const harnesses = HarnessesSchema.safeParse(merged.harnesses);
  return harnesses.success && !harnesses.data.some((id) => id === harness.id);
}

function parseAgentSettings<S>(
  id: string,
  merged: unknown,
  diagnosticSource: AgentSettingsSource,
  rootSettings: RawSettings,
  harness: HarnessKeys,
):
  | {ok: true; settings: Agent<S>["settings"]}
  | {ok: false; agent: InvalidAgent} {
  let effective = withoutOtherHarnessKeys(merged, harness);
  if (isRecord(effective)) {
    const defaults = Object.fromEntries(
      harness.rootDefaults.map((key) => [key, rootSettings[key]]),
    );
    effective = {...defaults, ...effective};
  }

  const parsed = harness.AgentSchema.safeParse(effective);
  if (parsed.success) {
    // AgentSchema is built from the shared schema and the harness's own, which
    // the settings type infers from. Only the prefix differs.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const settings = withoutOwnPrefix(
      parsed.data,
      harness,
    ) as Agent<S>["settings"];
    return {ok: true, settings};
  }

  const reason = unindent`
    Invalid agent settings for "${id}":
      Path: ${diagnosticSource.path}
      ${z.prettifyError(parsed.error)}
  `;
  return {
    ok: false,
    agent: {
      id,
      path: diagnosticSource.path,
      scope: diagnosticSource.scope,
      reason,
    },
  };
}

// ── Agent Prompt Files ─────────

async function loadAgentPrompts(configDirs: AgencyConfig["dirs"]): Promise<{
  prompts: ReadonlyMap<string, LoadableAgentPrompt>;
  agentOverrides: AgencyConfig["agentOverrides"];
}> {
  const discovered = await Promise.all(configDirs.map(loadAgentPromptsInDir));
  const prompts = new Map<string, LoadableAgentPrompt>();
  const agentOverrides: AgencyConfig["agentOverrides"][number][] = [];

  for (const prompt of discovered.flat()) {
    const replaced = prompts.get(prompt.id);
    if (replaced) {
      agentOverrides.push({
        id: prompt.id,
        replacedPath: replaced.path,
        replacementPath: prompt.path,
      });
    }
    prompts.set(prompt.id, prompt);
  }

  return {prompts, agentOverrides};
}

async function loadAgentPromptsInDir(
  configDir: AgencyConfigDir,
): Promise<readonly LoadableAgentPrompt[]> {
  if (!(await pathExists(configDir.agentsPath))) return [];

  const agentPaths = (await findAgentFiles(configDir.agentsPath)).toSorted();
  return Promise.all(
    agentPaths.map((agentPath) => loadAgentPrompt(configDir.scope, agentPath)),
  );
}

async function findAgentFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, {withFileTypes: true});
  const agentPaths: string[] = [];

  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      agentPaths.push(...(await findAgentFiles(entryPath)));
      continue;
    }

    if (
      (entry.isFile() || entry.isSymbolicLink()) &&
      path.extname(entry.name).toLowerCase() === AGENT_DEF_EXT
    ) {
      agentPaths.push(entryPath);
    }
  }

  return agentPaths;
}

async function loadAgentPrompt(
  scope: AgencyConfigScope,
  filePath: string,
): Promise<LoadableAgentPrompt> {
  const base = createAgentBase(scope, filePath);

  try {
    return {
      ...base,
      promptTemplate: await readFile(filePath, "utf8"),
    };
  } catch (cause) {
    const msg = errorMessage(cause);
    return {...base, reason: `Could not read agent file: ${msg}`};
  }
}

function createAgentBase(
  scope: AgencyConfigScope,
  filePath: string,
): Pick<Agent, "id" | "scope" | "path"> {
  const id = path.basename(filePath, path.extname(filePath));
  return {id, scope, path: filePath};
}
