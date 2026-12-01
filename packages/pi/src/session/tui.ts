import type {ExtensionContext} from "@earendil-works/pi-coding-agent";
import type {Agent} from "@reemus/harness-agency-core";
import {agentLabel} from "../agent/utils.js";

const AGENT_STATUS_KEY = "agency-agent";

export const setAgentStatus = (ctx: ExtensionContext, agent: Agent) => {
  const t = ctx.ui.theme;
  const text = ` ${t.bold(agentLabel(agent))}`;
  ctx.ui.setStatus(AGENT_STATUS_KEY, text);
};

export const clearAgentStatus = (ctx: ExtensionContext) => {
  ctx.ui.setStatus(AGENT_STATUS_KEY, undefined);
};
