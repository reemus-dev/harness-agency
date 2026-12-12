import type {Api, Model} from "@earendil-works/pi-ai";
import type {AgentOverride, InvalidAgent} from "@reemus/harness-agency-core";
import type {Agent} from "./config.js";
import {agentLabel, modelLabel} from "./labels.js";

/**
 * Warning copy as pure message producers. Each entry builds a string, and the
 * caller picks the level via `ctx.ui.notify(warn.x(...), "warning")`.
 */
export const warn = {
  unavailableModel: (agent: Agent, modelId: string) =>
    `Agent "${agentLabel(agent)}" model is unavailable: ${modelId}`,

  modelApplyFailed: (model: Model<Api>) =>
    `Model could not be applied (no API key?): ${modelLabel(model)}`,

  unavailableToolSelectors: (agent: Agent, selectors: readonly string[]) =>
    `Agent "${agentLabel(agent)}" unknown tools: ${selectors.join(", ")}`,

  invalidAgent: (agent: InvalidAgent) =>
    `Agent "${agent.id}" [${agent.scope}] failed to load: ${agent.reason}`,

  agentOverride: (override: AgentOverride) =>
    `Duplicate agent ID "${override.id}": ${override.replacedPath} was replaced by ${override.replacementPath}`,

  unavailableEnvironmentAgent: (agentId: string) =>
    `No usable Agency agent found for AGENCY_AGENT_ID: ${agentId}. Continuing startup selection.`,

  unavailableDefaultAgent: (defaultAgentId: string) =>
    `The default agent "${defaultAgentId}" is not available. Using Default Pi.`,

  subagentOnlyDefaultAgent: (defaultAgentId: string) =>
    `The default agent "${defaultAgentId}" is a subagent only. Using Default Pi.`,

  unavailablePersistedAgent: (agentId: string) =>
    `Previously selected agent is no longer available: ${agentId}. Using Default Pi.`,

  unavailableActiveAgent: (agentId: string) =>
    `Active agent is no longer available after reload: ${agentId}. Using Default Pi.`,

  lateContextFiles: (paths: readonly string[]) =>
    [
      "These context files are not in the prompt. They loaded after Agency rendered the agent's project_context section:",
      ...paths.map((path) => `  ${path}`),
      "If that section should include them, load the extension that adds them before Agency.",
    ].join("\n"),

  untrustedProject: (cwd: string) =>
    `Using global Agency config only: ${cwd} is not a trusted project. To use its .agents/agency, run /trust and restart Pi.`,

  subagentReloadFailed: (agentId: string, reason: string) =>
    `Subagent "${agentId}" could not be re-resolved on reload: ${reason}. Keeping the current agent.`,
} as const;
