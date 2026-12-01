import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type {AgencyConfig, Agent} from "../../agent/types.js";
import {agentLabel} from "../../agent/utils.js";
import type {AgentRuntime} from "../runtime.js";
import {SET_AGENT_COMMAND_NAME} from "./names.js";

type RuntimeGetter = () => AgentRuntime | undefined;

export type FullAgentSelection =
  | {kind: "baseline"}
  | {kind: "agent"; agent: Agent};

const DEFAULT_PI_LABEL = "Default Pi";

export function registerSelectControls(
  pi: ExtensionAPI,
  getRuntime: RuntimeGetter,
) {
  pi.registerShortcut("alt+a", {
    description: "Switch the active Agency agent",
    handler: async (ctx) => await selectActiveAgent(ctx, getRuntime),
  });

  pi.registerCommand(SET_AGENT_COMMAND_NAME, {
    description: "Switch the active Agency agent",
    handler: async (_args, ctx) => await selectActiveAgent(ctx, getRuntime),
  });
}

async function selectActiveAgent(
  ctx: ExtensionContext,
  getRuntime: RuntimeGetter,
) {
  if (!ctx.isIdle()) {
    ctx.ui.notify("Cannot switch agent while agent is busy", "warning");
    return;
  }
  const runtime = getRuntime();
  if (!runtime) {
    ctx.ui.notify("Agency runtime not loaded", "warning");
    return;
  }

  // Mode symmetry: primary sessions hide subagent-only
  // definitions, subagent sessions hide primary-only ones.
  const hiddenMode =
    runtime.sessionMode.kind === "subagent" ? "primary" : "subagent";
  const selectable = runtime.agents.filter(
    (agent) => agent.settings.mode !== hiddenMode,
  );
  const selection = await selectAgent(ctx, selectable, "Set agent");
  if (!selection) return;

  switch (selection.kind) {
    case "baseline": {
      await runtime.restoreBaseline({ctx, persist: true});
      ctx.ui.notify("Using Default Pi");
      return;
    }
    case "agent": {
      const {agent} = selection;
      await runtime.setAgent({ctx, agent, persist: true});
      ctx.ui.notify(`Using agent: ${agentLabel(agent)}`);
      return;
    }
  }
}

/** Select TUI for choosing between Default Pi and an Agency agent. */
export async function selectAgent(
  ctx: ExtensionContext,
  agents: AgencyConfig["agents"],
  title = "Select an agent",
): Promise<FullAgentSelection | undefined> {
  const {signal} = ctx;
  const t = ctx.ui.theme;

  const agentOptions = buildAgentOptionsMap(agents)
    .entries()
    .map(([label, agent]): [string, FullAgentSelection] => [
      label,
      {kind: "agent", agent},
    ]);

  const optionsMap = new Map<string, FullAgentSelection>([
    [t.italic(DEFAULT_PI_LABEL), {kind: "baseline"}],
    ...agentOptions,
  ]);

  const options = [...optionsMap.keys()];
  const selected = await ctx.ui.select(title, options, {signal});

  if (!selected) return;

  return optionsMap.get(selected);
}

/** Select TUI for choosing an Agency agent. */
export async function selectAgencyAgent(
  ctx: ExtensionContext,
  agents: AgencyConfig["agents"],
  title = "Select an agent",
): Promise<Agent | undefined> {
  const {signal} = ctx;
  const optionsMap = buildAgentOptionsMap(agents);
  const selected = await ctx.ui.select(title, [...optionsMap.keys()], {signal});
  if (!selected) return;
  return optionsMap.get(selected);
}

function buildAgentOptionsMap(
  agents: AgencyConfig["agents"],
): Map<string, Agent> {
  const optionsMap = new Map<string, Agent>();

  for (const agent of agents) {
    optionsMap.set(agentOptionLabel(agent), agent);
  }

  return optionsMap;
}

function agentOptionLabel(agent: Agent) {
  const {name, description} = agent.settings;
  let label = `${agent.id} [${agent.scope}]`;

  if (name) label += ` — ${name}`;

  if (description) label += `: ${description}`;

  return label;
}
