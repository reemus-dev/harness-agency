import {
  closeHerdrLaunch,
  createHerdrSubagentLauncher,
} from "./herdr/launcher.js";
import type {SubagentLauncher, SubagentLauncherOptions} from "./launcher.js";
import type {LaunchRef} from "./refs.js";
import {closeRexLaunch, createRexSubagentLauncher} from "./rex/launcher.js";

type LaunchKind = LaunchRef["kind"];

const LAUNCHERS = {
  herdr: createHerdrSubagentLauncher,
  rex: createRexSubagentLauncher,
} satisfies Record<
  LaunchKind,
  (options?: SubagentLauncherOptions) => SubagentLauncher
>;

/**
 * The multiplexer the caller runs inside, checked in priority order. A caller
 * inside none of them falls back to Herdr.
 */
export function detectLaunchKind(
  env: NodeJS.ProcessEnv = process.env,
): LaunchKind {
  if (env.REX_BLOCK) return "rex";
  return "herdr";
}

/** Picks the launcher for new children from the caller's multiplexer. */
export function selectLauncher(
  env: NodeJS.ProcessEnv = process.env,
  options: SubagentLauncherOptions = {},
): SubagentLauncher {
  return LAUNCHERS[detectLaunchKind(env)](options);
}

/**
 * Closes a launched child through the multiplexer recorded in its ref,
 * whichever multiplexer the caller runs in.
 */
export async function closeLaunch(ref: LaunchRef): Promise<void> {
  switch (ref.kind) {
    case "herdr": {
      await closeHerdrLaunch(ref);
      return;
    }
    case "rex": {
      await closeRexLaunch(ref);
    }
  }
}
