import type {Api, Model} from "@earendil-works/pi-ai";
import {
  buildSessionContext,
  type ExtensionContext,
  type SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import {PiThinkingSchema} from "@reemus/harness-agency-core";
import type {
  AgencyMode,
  AgencyPrimaryModeConfig,
  AgencyReapplyResult,
  PrimaryStartupCli,
} from "../session/mode.js";
import {readAgentSelectionEntry} from "../session/persistence.js";
import type {
  AgentModelThinkingActivation,
  AgentModelThinkingOverrides,
  AgentRuntime,
} from "../session/runtime.js";
import {warn} from "../warnings.js";

/**
 * Primary-session activation: the environment-selected agent when usable, then
 * the persisted `/ag-set` choice, then the configured default agent.
 */
export function createPrimaryMode(
  modeConfig: AgencyPrimaryModeConfig,
  sessionStartReason?: SessionStartEvent["reason"],
): AgencyMode {
  return {
    ...modeConfig,
    activate: (runtime, ctx) =>
      restoreSelection(
        runtime,
        ctx,
        sessionStartReason,
        modeConfig.agentId,
        modeConfig.startupCli,
      ),
    reapply: reapplyActiveAgent,
  };
}

/**
 * Applies the environment selection without persisting it, falling through to
 * the persisted or configured selection when unavailable. Re-applies the
 * agent's durable Pi state because Pi does not carry the full set (active
 * tools) across session starts.
 */
async function restoreSelection(
  runtime: AgentRuntime,
  ctx: ExtensionContext,
  sessionStartReason?: SessionStartEvent["reason"],
  requestedAgentId?: string,
  startupCli?: PrimaryStartupCli,
) {
  const modelThinking = resolveModelThinkingActivation(
    sessionStartReason,
    ctx,
    startupCli,
  );

  if (requestedAgentId) {
    const requestedAgent = runtime.config.agents.find(
      (agent) => agent.id === requestedAgentId,
    );

    if (requestedAgent && requestedAgent.settings.mode !== "subagent") {
      await runtime.setAgent({
        ctx,
        agent: requestedAgent,
        persist: false,
        ...(modelThinking === undefined ? {} : {modelThinking}),
      });
      return;
    }

    ctx.ui.notify(
      warn.unavailableEnvironmentAgent(requestedAgentId),
      "warning",
    );
  }

  const persisted = readAgentSelectionEntry(ctx);

  // No explicit choice in this session: use the configured default
  // agent, warning when it is missing or not usable in the primary session
  if (!persisted) {
    const defaultAgent = runtime.getDefaultAgent();

    if (defaultAgent) {
      if (defaultAgent.settings.mode === "subagent") {
        ctx.ui.notify(
          warn.subagentOnlyDefaultAgent(defaultAgent.id),
          "warning",
        );
        return;
      }
      await runtime.setAgent({
        ctx,
        agent: defaultAgent,
        persist: false,
        ...(modelThinking === undefined ? {} : {modelThinking}),
      });
      return;
    }

    const defaultAgentId = runtime.getDefaultAgentId();
    if (defaultAgentId) {
      ctx.ui.notify(warn.unavailableDefaultAgent(defaultAgentId), "warning");
    }

    return;
  }

  // Explicit baseline selection: stay on plain Pi and suppress the default.
  if (persisted.agentId === null) return;

  const agent = runtime.config.agents.find((a) => a.id === persisted.agentId);
  if (agent) {
    await runtime.setAgent({
      ctx,
      agent,
      persist: false,
      ...(modelThinking === undefined ? {} : {modelThinking}),
    });
    return;
  }

  ctx.ui.notify(warn.unavailablePersistedAgent(persisted.agentId), "warning");
}

function resolveModelThinkingActivation(
  sessionStartReason: SessionStartEvent["reason"] | undefined,
  ctx: ExtensionContext,
  startupCli: PrimaryStartupCli | undefined,
): AgentModelThinkingActivation | undefined {
  const restoresSessionModel =
    sessionStartReason === "reload" ||
    sessionStartReason === "resume" ||
    sessionStartReason === "fork" ||
    (sessionStartReason === "startup" &&
      buildSessionContext(ctx.sessionManager.getBranch()).messages.length > 0);

  if (restoresSessionModel) return "preserve";
  return resolveStartupOverrides(startupCli, ctx.model);
}

function resolveStartupOverrides(
  startupCli: PrimaryStartupCli | undefined,
  activeModel: Model<Api> | undefined,
): AgentModelThinkingOverrides | undefined {
  if (!startupCli) return;

  const thinking =
    startupCli.thinking ?? modelArgumentThinking(startupCli.model, activeModel);

  return {
    model: startupCli.model !== undefined,
    ...(thinking ? {thinking} : {}),
  };
}

function modelArgumentThinking(
  modelArgument: string | undefined,
  activeModel: Model<Api> | undefined,
) {
  if (!modelArgument) return;

  const separator = modelArgument.lastIndexOf(":");
  if (separator < 1) return;

  const parsedThinking = PiThinkingSchema.safeParse(
    modelArgument.slice(separator + 1),
  );
  if (!parsedThinking.success) return;
  if (!activeModel) return parsedThinking.data;

  const providerPrefix = `${activeModel.provider}/`;
  const pattern = modelArgument
    .toLowerCase()
    .startsWith(providerPrefix.toLowerCase())
    ? modelArgument.slice(providerPrefix.length)
    : modelArgument;
  const normalizedPattern = pattern.toLowerCase();
  const activeReferences = [activeModel.id, activeModel.name];
  const matchedAsFullModel = activeReferences.some((reference) =>
    reference?.toLowerCase().includes(normalizedPattern),
  );

  return matchedAsFullModel ? undefined : parsedThinking.data;
}

/**
 * Keeps the current agent choice across a config reload, clearing it when the
 * agent no longer exists in the reloaded config.
 */
async function reapplyActiveAgent(
  runtime: AgentRuntime,
  ctx: ExtensionContext,
): Promise<AgencyReapplyResult> {
  const activeAgentId = runtime.getActiveAgent()?.id;
  if (!activeAgentId) return "applied";

  const activeAgent = runtime.config.agents.find(
    (agent) => agent.id === activeAgentId,
  );

  if (!activeAgent) {
    ctx.ui.notify(warn.unavailableActiveAgent(activeAgentId), "warning");
    await runtime.restoreBaseline({ctx, persist: false});
    return "applied";
  }

  await runtime.setAgent({ctx, agent: activeAgent, persist: false});
  return "applied";
}
