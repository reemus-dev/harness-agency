import type {ThinkingLevel} from "@earendil-works/pi-agent-core";
import type {Api, Model} from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {PiThinkingSchema} from "../agent/types.js";
import {readPiAgentDefaults} from "../utils/pi-settings.js";
import {warn} from "../warnings.js";

/**
 * Pi's global default model and thinking level, read from settings.json (the
 * stable source for what `default` means). The model is resolved against the
 * live registry. An id no longer present degrades to `undefined` so callers
 * leave the session model unchanged rather than failing. An absent thinking
 * default falls back to the live level, which makes resolution a no-op (nothing
 * to change).
 */
export async function readModelThinkingDefaults(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Promise<{model: Model<Api> | undefined; thinking: ThinkingLevel}> {
  const defaults = await readPiAgentDefaults();

  const model =
    defaults?.provider && defaults.model
      ? // eslint-disable-next-line unicorn/no-array-method-this-argument -- ModelRegistry#find(provider, id), not Array#find
        ctx.modelRegistry.find(defaults.provider, defaults.model)
      : undefined;

  const parsedThinking = PiThinkingSchema.safeParse(defaults?.thinking);
  const thinking = parsedThinking.success
    ? parsedThinking.data
    : pi.getThinkingLevel();

  return {model, thinking};
}

/**
 * Applies model and thinking to the live session without moving global
 * defaults.
 */
export async function setModelAndThinking(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  target: {model: Model<Api> | undefined; thinking: ThinkingLevel},
): Promise<void> {
  // Model before thinking: Pi clamps the thinking level against the
  // active model, so the model must be current first.
  if (target.model && !sameModel(target.model, ctx.model)) {
    const applied = await pi.setModel(target.model);
    if (!applied) {
      ctx.ui.notify(warn.modelApplyFailed(target.model), "warning");
    }
  }

  if (target.thinking !== pi.getThinkingLevel()) {
    pi.setThinkingLevel(target.thinking);
  }
}

function sameModel(
  a: Model<Api> | undefined,
  b: Model<Api> | undefined,
): boolean {
  if (!a || !b) return false;
  return a.provider === b.provider && a.id === b.id;
}
