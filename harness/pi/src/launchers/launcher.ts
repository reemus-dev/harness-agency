import path from "node:path";
import {createFileSlotLimiter} from "@reemus/harness-agency-core/utils/concurrency";
import {agencyLocksDirectory} from "../constants.js";
import type {
  SubagentSpawnCommand,
  SubagentSpawnDetails,
} from "../subagent-tool/spawn.js";
import type {LaunchRef} from "./refs.js";

export type SubagentLaunchRequest = {
  name: string;
  command: SubagentSpawnCommand;
  details: SubagentSpawnDetails;
};

/** Physical launch watched until the child control socket is ready. */
export type SubagentLaunchHandle = {
  /** Locator for a parent that closes the child later. */
  ref: LaunchRef;
  waitForExit(signal: AbortSignal): Promise<void>;
  /** Stops watching the launch without closing it. */
  release(): void;
  stop(): Promise<void>;
};

export type SubagentLauncherOptions = {
  /** Shell that builds the child environment. Defaults to the account's. */
  loginShellPath?: string;
};

export type SubagentLauncher = {
  start(request: SubagentLaunchRequest): Promise<SubagentLaunchHandle>;
};

/**
 * Serializes a launcher's find-or-create of its shared container across
 * processes, so concurrent spawns cannot each create one. Re-checking inside
 * the lock also self-heals a container removed externally between spawns.
 */
export async function withContainerLock<T>(
  name: string,
  operation: () => Promise<T>,
): Promise<T> {
  const limiter = createFileSlotLimiter({
    name,
    slots: 1,
    rootDir: await agencyLocksDirectory(),
  });
  return limiter.run({}, operation);
}

/** Tab label shared by every multiplexer, unique per invocation. */
export function launchLabel(request: SubagentLaunchRequest): string {
  const project = labelSegment(path.basename(request.command.cwd) || "project");
  const agent = labelSegment(request.name);
  const {continuationId, invocation} = request.details;
  return `${project}-${agent}-${continuationId}-${invocation}`;
}

function labelSegment(value: string): string {
  return (
    value
      .trim()
      .replaceAll(/[^A-Za-z0-9._-]+/gu, "-")
      .replaceAll(/^-+|-+$/gu, "") || "unknown"
  );
}
