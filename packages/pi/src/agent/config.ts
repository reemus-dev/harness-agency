import {readdir, readFile} from "node:fs/promises";
import path from "node:path";
import {filterAsync, sortBy} from "es-toolkit";
import {parse as parseYaml} from "yaml";
import {z} from "zod";
import {globalAgencyDir} from "../constants.js";
import {errorMessage} from "../utils/errors.js";
import {pathExists} from "../utils/filesystem.js";
import {unindent} from "../utils/text.js";
import type {
  AgencyConfig,
  AgencyConfigDir,
  AgencyConfigScope,
  AgencySettings,
  Agent,
  InvalidAgent,
} from "./types.js";
import {AgencySettingsFileSchema, AgentSettingsSchema} from "./types.js";

const SETTINGS_FILENAMES = ["settings.yaml", "settings.yml"] as const;
const AGENT_DEF_EXT = ".md";

type AgentPrompt = Pick<Agent, "id" | "path" | "scope" | "promptTemplate">;
type InvalidAgentPrompt = Pick<
  InvalidAgent,
  "id" | "path" | "scope" | "reason"
>;
type LoadableAgentPrompt = AgentPrompt | InvalidAgentPrompt;

type ScopedSettings = {
  scope: AgencyConfigScope;
  path: string;
  settings: AgencySettings;
  agents: Readonly<Record<string, unknown>>;
};

type AgentSettingsSource = {
  scope: AgencyConfigScope;
  path: string;
  value: unknown;
};

/** Loads merged global/project Agency settings, agents, and template paths. */
export async function loadAgencyConfig(options: {
  cwd: string;
  homedir: string;
}): Promise<AgencyConfig> {
  const globalPath = globalAgencyDir(options.homedir);
  const projectPath = path.join(options.cwd, ".agents", "agency");

  const global: AgencyConfigDir = {
    scope: "global",
    path: globalPath,
    agentsPath: path.join(globalPath, "agents"),
    templatesPath: path.join(globalPath, "templates"),
  };
  const project: AgencyConfigDir = {
    scope: "project",
    path: projectPath,
    agentsPath: path.join(projectPath, "agents"),
    templatesPath: path.join(projectPath, "templates"),
  };
  const dirs: AgencyConfig["dirs"] = {global, project};

  const [settingsByScope, loadedPrompts] = await Promise.all([
    loadAgencySettings(dirs),
    loadAgentPrompts(dirs),
  ]);
  const settings = mergeAgencySettings(settingsByScope);
  const loadedAgents = buildAgents(
    settingsByScope,
    loadedPrompts.prompts,
    settings,
  );
  const disabledAgentIds = new Set(settings.disableAgents);
  const isAgentEnabled = ({id}: {id: string}) => !disabledAgentIds.has(id);

  return {
    dirs,
    settings,
    agents: loadedAgents.agents.filter(isAgentEnabled),
    disabledAgents: loadedAgents.agents.filter(
      (agent) => !isAgentEnabled(agent),
    ),
    invalidAgents: loadedAgents.invalidAgents.filter(isAgentEnabled),
    agentOverrides: loadedPrompts.agentOverrides.filter(isAgentEnabled),
  };
}

// ── Settings Files ─────────

async function loadAgencySettings(
  configDirs: AgencyConfig["dirs"],
): Promise<readonly ScopedSettings[]> {
  const loaded = await Promise.all([
    loadAgencySettingsInDir(configDirs.global),
    loadAgencySettingsInDir(configDirs.project),
  ]);
  return loaded.filter((settings) => settings !== undefined);
}

async function loadAgencySettingsInDir(
  configDir: AgencyConfigDir,
): Promise<ScopedSettings | undefined> {
  const settingsPaths = SETTINGS_FILENAMES.map((filename) =>
    path.join(configDir.path, filename),
  );
  const [settingsPath] = await filterAsync(settingsPaths, pathExists);
  if (!settingsPath) return;

  try {
    const source = await readFile(settingsPath, "utf8");
    const yaml = parseYaml(source) ?? {};
    const {agents = {}, ...settings} = AgencySettingsFileSchema.parse(yaml);
    return {
      scope: configDir.scope,
      path: settingsPath,
      settings,
      agents,
    };
  } catch (cause) {
    if (cause instanceof z.ZodError) {
      const pretty = z.prettifyError(cause);
      throw new TypeError(
        `Invalid agency settings in ${settingsPath}:\n\n${pretty}`,
        {cause},
      );
    }

    const msg = errorMessage(cause);
    throw new SyntaxError(
      `Invalid agency settings YAML in ${settingsPath}: ${msg}`,
      {cause},
    );
  }
}

function mergeAgencySettings(
  settingsByScope: readonly ScopedSettings[],
): AgencySettings {
  const merged: AgencySettings = {};
  for (const {settings} of settingsByScope) {
    Object.assign(merged, settings);
  }
  return merged;
}

// ── Agents ─────────

function buildAgents(
  settingsByScope: readonly ScopedSettings[],
  prompts: ReadonlyMap<string, LoadableAgentPrompt>,
  defaults: Pick<AgencySettings, "tools" | "skills">,
): Pick<AgencyConfig, "agents" | "invalidAgents"> {
  const settings = collectAgentSettings(settingsByScope);
  const ids = new Set([...settings.keys(), ...prompts.keys()]);
  const agents: Agent[] = [];
  const invalidAgents: InvalidAgent[] = [];

  for (const id of ids) {
    const prompt = prompts.get(id);
    const scopedSettings = settings.get(id);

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

    const settingsResult = parseEffectiveAgentSettings(
      id,
      scopedSettings,
      defaults,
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

function parseEffectiveAgentSettings(
  id: string,
  sources: readonly AgentSettingsSource[],
  defaults: Pick<AgencySettings, "tools" | "skills">,
): {ok: true; settings: Agent["settings"]} | {ok: false; agent: InvalidAgent} {
  const diagnosticSource = sources.at(-1)!;
  let merged: unknown = {};

  for (const source of sources) {
    if (!isRecord(merged) || !isRecord(source.value)) {
      merged = source.value;
      continue;
    }
    merged = {...merged, ...source.value};
  }

  if (isRecord(merged)) {
    merged = {tools: defaults.tools, skills: defaults.skills, ...merged};
  }
  const parsed = AgentSettingsSchema.safeParse(merged);
  if (parsed.success) return {ok: true, settings: parsed.data};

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ── Agent Prompt Files ─────────

async function loadAgentPrompts(configDirs: AgencyConfig["dirs"]): Promise<{
  prompts: ReadonlyMap<string, LoadableAgentPrompt>;
  agentOverrides: AgencyConfig["agentOverrides"];
}> {
  const discovered = await Promise.all([
    loadAgentPromptsInDir(configDirs.global),
    loadAgentPromptsInDir(configDirs.project),
  ]);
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
