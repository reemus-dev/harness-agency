import path from "node:path";
import type {ThinkingLevel} from "@earendil-works/pi-agent-core";
import {
  type ExtensionContext,
  parseArgs,
} from "@earendil-works/pi-coding-agent";
import {
  AGENCY_AGENT_ID_ENV,
  AGENCY_CONTROL_SOCKET_ENV,
  AGENCY_END_FILE_ENV,
  AGENCY_PARENT_SESSION_ID_ENV,
  AGENCY_SUBAGENT_ID_ENV,
} from "../constants.js";
import type {AgentRuntime} from "./runtime.js";

export type PrimaryStartupCli = {
  model?: string;
  thinking?: ThinkingLevel;
};

export type AgencyPrimaryModeConfig = {
  kind: "primary";
  agentId?: string;
  startupCli?: PrimaryStartupCli;
};

export type AgencySubagentModeConfig = {
  kind: "subagent";
  agentId: string;
  parentSessionId: string | null;
  controlSocketPath: string | undefined;
  endFilePath: string | undefined;
};

/** How this Agency session runs, derived once at session start. */
export type AgencyModeConfig =
  | AgencyPrimaryModeConfig
  | AgencySubagentModeConfig;

/**
 * Mode-specific agent config and activation, implemented in `modes/`
 * (`primary-`/`subagent-` prefixed files) and injected at runtime creation so
 * the session layer never owns a single mode's behavior.
 */
export type AgencyReapplyResult = "applied" | "keep-existing";

export type AgencyModeHandlers = {
  /** Applies the session's agent when the runtime is created. */
  activate(runtime: AgentRuntime, ctx: ExtensionContext): Promise<void>;
  /** Re-applies the agent after a config reload. */
  reapply(
    runtime: AgentRuntime,
    ctx: ExtensionContext,
  ): Promise<AgencyReapplyResult>;
};

export type AgencyMode = AgencyModeConfig & AgencyModeHandlers;

// ── Resolve Mode Config ─────────

/**
 * Outcome of resolving the session mode. The valid outcomes are the mode config
 * itself; the only extra state is a subagent invocation whose flag or
 * environment could not be honored. Primary mode never fails, so a
 * `subagent-invalid` result is the sole failure and is always subagent-scoped.
 */
export type ModeResolution =
  | AgencyModeConfig
  | {kind: "subagent-invalid"; reason: string};

/** Derives the session mode from the Agency subagent environment. */
export function resolveAgencyModeConfig(
  env: NodeJS.ProcessEnv,
  argv: string[] = [],
): ModeResolution {
  const subagentId = env[AGENCY_SUBAGENT_ID_ENV]?.trim();

  if (!subagentId) {
    const agentId = env[AGENCY_AGENT_ID_ENV]?.trim() || undefined;
    const {model, thinking} = parseArgs(argv);
    const startupCli = model || thinking ? {model, thinking} : undefined;

    return {
      kind: "primary",
      ...(agentId ? {agentId} : {}),
      ...(startupCli ? {startupCli} : {}),
    };
  }

  const parentSessionId = env[AGENCY_PARENT_SESSION_ID_ENV]?.trim() || null;
  const controlSocketPath = env[AGENCY_CONTROL_SOCKET_ENV];
  const endFilePath = env[AGENCY_END_FILE_ENV];

  for (const [name, value] of [
    [AGENCY_CONTROL_SOCKET_ENV, controlSocketPath],
    [AGENCY_END_FILE_ENV, endFilePath],
  ] as const) {
    if (typeof value === "string" && !path.isAbsolute(value)) {
      return {
        kind: "subagent-invalid",
        reason: `${name} must be an absolute path, got "${value}"`,
      };
    }
  }

  return {
    kind: "subagent",
    agentId: subagentId,
    parentSessionId,
    controlSocketPath,
    endFilePath,
  };
}
