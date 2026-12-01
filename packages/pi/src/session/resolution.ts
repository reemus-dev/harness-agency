import path from "node:path";
import picomatch from "picomatch";
import type {ThinkingLevel} from "@earendil-works/pi-agent-core";
import type {Api, Model} from "@earendil-works/pi-ai";
import type {Skill, ToolInfo} from "@earendil-works/pi-coding-agent";
import type {
  AgentModelTarget,
  AgentSettings,
} from "@reemus/harness-agency-core";

type UnmatchedToolsWarning = {
  kind: "unmatched-tools";
  selectors: readonly string[];
};

type UnavailableModelWarning = {kind: "unavailable-model"; modelId: string};

export type ResolutionWarning = UnmatchedToolsWarning | UnavailableModelWarning;

/**
 * Modifies the live active tool set. Exclusions win and unmatched selectors
 * warn.
 */
export function resolveTools(params: {
  selectors: AgentSettings["tools"];
  activeTools: readonly string[];
  allTools: readonly ToolInfo[];
}): {tools: readonly string[]; warning: UnmatchedToolsWarning | null} {
  const {selectors, activeTools, allTools} = params;

  const tools = new Set(activeTools);
  const unmatched = new Set<string>();

  for (const operation of ["include", "exclude"] as const) {
    for (const selector of selectors?.[operation] ?? []) {
      let matched = false;
      for (const tool of allTools) {
        if (picomatch.isMatch(tool.name, selector)) {
          if (operation === "include") tools.add(tool.name);
          else tools.delete(tool.name);
          matched = true;
        }
      }
      if (!matched) unmatched.add(selector);
    }
  }

  return {
    tools: [...tools],
    warning:
      unmatched.size > 0
        ? {kind: "unmatched-tools", selectors: [...unmatched]}
        : null,
  };
}

/**
 * Resolves the agent's "provider/model-id" against the registry. "default" or
 * absent keeps the global default model. An unavailable id falls back to the
 * default and surfaces as a warning.
 */
export function resolveModel(params: {
  modelId: AgentModelTarget["model"];
  models: readonly Model<Api>[];
  defaultModel: Model<Api> | undefined;
}): {model: Model<Api> | undefined; warning: UnavailableModelWarning | null} {
  const {modelId, models, defaultModel} = params;

  if (modelId === "default") {
    return {model: defaultModel, warning: null};
  }

  const resolved = findModel(models, modelId);
  if (resolved) {
    return {model: resolved, warning: null};
  }

  return {
    model: defaultModel,
    warning: {kind: "unavailable-model", modelId},
  };
}

/**
 * Resolves the agent's thinking level. "default" or absent keeps the global
 * default level.
 */
export function resolveThinking(params: {
  thinking: AgentModelTarget["thinking"];
  defaultThinking: ThinkingLevel;
}): ThinkingLevel {
  const {thinking, defaultThinking} = params;
  return thinking === "default" ? defaultThinking : thinking;
}

/**
 * Resolves skill selectors against prompt-build options. Separate because its
 * input only exists at prompt render time: Pi exposes skills via prompt
 * options, not durable runtime state.
 */
export function resolveSkills(params: {
  selectors: AgentSettings["skills"];
  availableSkills: readonly Skill[];
  cwd: string;
}): readonly Skill[] {
  const {selectors, availableSkills, cwd} = params;

  const skills = new Set<Skill>(
    selectors?.base === "none" ? [] : availableSkills,
  );

  for (const operation of ["include", "exclude"] as const) {
    for (const selector of selectors?.[operation] ?? []) {
      const resolvedPath = path.resolve(cwd, selector);
      for (const skill of availableSkills) {
        if (
          picomatch.isMatch(skill.name, selector) ||
          skill.filePath === resolvedPath
        ) {
          if (operation === "include") skills.add(skill);
          else skills.delete(skill);
        }
      }
    }
  }

  return [...skills];
}

/** Finds a "provider/model-id" string in the model registry. */
function findModel(
  models: readonly Model<Api>[],
  modelId: string,
): Model<Api> | undefined {
  const separator = modelId.indexOf("/");
  if (separator <= 0 || separator === modelId.length - 1) return;

  const provider = modelId.slice(0, separator);
  const id = modelId.slice(separator + 1);

  return models.find((model) => model.provider === provider && model.id === id);
}
