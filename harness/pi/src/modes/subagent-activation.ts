import type {ExtensionContext} from "@earendil-works/pi-coding-agent";
import type {AgencyConfig, Agent} from "@reemus/harness-agency-core";
import type {
  AgencyMode,
  AgencyReapplyResult,
  AgencySubagentModeConfig,
} from "../session/mode.js";
import {readAgentSelectionEntry} from "../session/persistence.js";
import type {AgentRuntime} from "../session/runtime.js";
import {warn} from "../warnings.js";

/**
 * Subagent activation: the flag-referenced definition. At session start a
 * resolution failure throws (the child must not run as plain Pi). On reload it
 * warns and keeps the current in-memory agent instead of exiting mid-session.
 */
export function createSubagentMode(
  modeConfig: AgencySubagentModeConfig,
): AgencyMode {
  return {
    ...modeConfig,
    activate: async (runtime, ctx) => {
      await activateOrReapply("activate", runtime, ctx, modeConfig);
    },
    reapply: (runtime, ctx) =>
      activateOrReapply("reapply", runtime, ctx, modeConfig),
  };
}

/**
 * Activates or re-applies the agent in subagent mode, persisting the selection
 * only when it differs from the session's persisted entry, so repeated resumes
 * append nothing.
 */
async function activateOrReapply(
  event: "activate" | "reapply",
  runtime: AgentRuntime,
  ctx: ExtensionContext,
  {agentId}: AgencySubagentModeConfig,
): Promise<AgencyReapplyResult> {
  const {config} = runtime;
  const resolution = resolveSubagentModeAgent({agentId, config});

  if (!resolution.ok) {
    if (event === "reapply") {
      ctx.ui.notify(
        warn.subagentReloadFailed(agentId, resolution.reason),
        "warning",
      );
      return "keep-existing";
    }

    throw new SubagentActivationError(agentId, resolution.reason);
  }

  const {agent} = resolution;
  const persisted = readAgentSelectionEntry(ctx);
  const persist = persisted?.agentId !== agent.id;
  await runtime.setAgent({ctx, agent, persist});
  return "applied";
}

/**
 * Subagent activation failed in a way the session must not survive: a child
 * silently running as plain Pi is worse than not running.
 */
export class SubagentActivationError extends Error {
  constructor(agentId: string, reason: string) {
    super(`Cannot activate subagent "${agentId}": ${reason}`);
    this.name = "SubagentActivationError";
  }
}

// ── Resolve Agent ─────────

type AgentResolutionResult =
  | {ok: true; agent: Agent}
  | {ok: false; reason: string};

/**
 * Resolves a subagent id against the loaded catalog, rejecting primary-only
 * definitions.
 */
export function resolveSubagentModeAgent(params: {
  agentId: string;
  config: AgencyConfig;
}): AgentResolutionResult {
  const {agentId, config} = params;

  const agent = config.agents.find((a) => a.id === agentId);

  if (!agent) {
    const invalid = config.invalidAgents.find((a) => a.id === agentId);
    return {
      ok: false,
      reason: invalid
        ? `definition found but invalid: ${invalid.reason}`
        : "agent not found in global or project catalogs",
    };
  }

  if (agent.settings.mode === "primary") {
    return {
      ok: false,
      reason: 'agent is primary-only (mode: "primary")',
    };
  }

  return {ok: true, agent};
}
