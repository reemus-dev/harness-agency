import type {Api, Model} from "@earendil-works/pi-ai";
import type {Agent} from "@reemus/harness-agency-core";

export function agentLabel(agent: Agent) {
  return agent.settings.name ?? agent.id;
}
export const modelLabel = (model: Model<Api>) =>
  `${model.provider}/${model.id}`;
