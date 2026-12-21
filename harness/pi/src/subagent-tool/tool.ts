import path from "node:path";
import {type Static, Type as T} from "typebox";
import {
  getAgentDir,
  type ToolDefinition,
  type UsageRecord,
} from "@earendil-works/pi-coding-agent";
import {globalAgencyDir} from "@reemus/harness-agency-core";
import {unindent} from "@reemus/harness-agency-core/utils/text";
import type {AgentModelTarget} from "../config.js";
import {selectLauncher} from "../launchers/registry.js";
import type {AgentRuntime} from "../session/runtime.js";
import {resolveExtensionSelection} from "./extension-selection.js";
import {
  allocateModelTarget,
  type AllocateModelTargetParams,
} from "./model-pool.js";
import {registerSubagentPresenter} from "./presenter.js";
import {renderSubagentCall, renderSubagentResult} from "./renderer.js";
import {
  sessionStem,
  SubagentContinuationError,
  SubagentPreparationError,
} from "./spawn.js";
import {
  type CreateSubagentParams,
  Subagent,
  SubagentStartupError,
} from "./subagent.js";
import {
  createCompletedSubagentResult,
  createErrorSubagentResult,
  createFailedSubagentResult,
  createInvalidSubagentToolResult,
  createRunningSubagentToolResult,
  createSubagentToolActivity,
  type SubagentToolActivity,
  type SubagentToolDetails,
  type SubagentToolResult,
} from "./tool-result.js";

const TOOL_NAME = "subagent";
const TOOL_LABEL = "Subagent";
const TOOL_DESCRIPTION = [
  "Run an Agency subagent in an isolated Pi session and return its final message.",
  "The call blocks until the subagent finishes.",
  "Parallel calls run separate conversations at the same time.",
  "The subagent sees only the prompt, not this conversation.",
  "The result includes a continuation id.",
  "Pass it as continuationId to follow up in the same conversation, which runs one call at a time.",
  "A response too large to return is saved to a file, and the result gives its path.",
].join(" ");
const PROMPT_SNIPPET =
  "Delegate a self-contained task to a specialized Agency subagent";
const PROMPT_GUIDELINES = [
  "Use subagent for isolated research, review, or implementation tasks that can complete without the parent conversation context.",
  "Give a new subagent conversation all required file paths, constraints, and acceptance criteria in the prompt.",
  "Continue an earlier subagent when following up on its work or asking it to verify prior findings. Start a new conversation when independence matters.",
  "Choose an agent id from the available subagents.",
  "For a new conversation, select an optional variant from that subagent's descriptions when the task warrants it.",
];
const STATUS_UPDATE_INTERVAL_MS = 1000;
const STATUS_UPDATE_TIMEOUT_MS = 1000;

// ── Schema & Types ─────────

const SubagentToolParamsSchema = T.Object(
  {
    agentId: T.String({
      description:
        "Id of an agent that can run as a subagent. An unknown id returns the available ids",
    }),
    prompt: T.String({
      description:
        "Instructions for this invocation. New conversations need all required context",
    }),
    variant: T.Optional(
      T.String({
        description:
          "The variant if supported for the subagent. Ignored when continuing a conversation",
      }),
    ),
    continuationId: T.Optional(
      T.String({
        description:
          "Continuation id returned by an earlier call. Omit to start a new conversation",
      }),
    ),
    name: T.Optional(
      T.String({description: "Optional display name for the launched child"}),
    ),
  },
  {additionalProperties: false},
);

export type SubagentToolParams = Static<typeof SubagentToolParamsSchema>;

export type SubagentToolDefinition = ToolDefinition<
  typeof SubagentToolParamsSchema,
  SubagentToolDetails,
  unknown
>;

type SubagentToolRuntime = Pick<
  AgentRuntime,
  "listSubagents" | "sessionMode" | "projectTrusted"
>;

export type SubagentToolOptions = {
  agencyExtensionPath: string;
  replaceInstalledAgency?: boolean;
  getRuntime(): SubagentToolRuntime | undefined;
  createSubagent?(params: CreateSubagentParams): Promise<Subagent>;
  allocateModelTarget?: (
    params: AllocateModelTargetParams,
  ) => Promise<AgentModelTarget>;
  /** Adds a child's usage to the parent session, where Pi supports it. */
  appendUsage?: (record: UsageRecord) => void;
};

// ── Updates ─────────

type StatusUpdateHandle = {
  activity: () => SubagentToolActivity;
  refresh: () => Promise<void>;
  stop: () => void;
};

function startStatusUpdates(
  child: Subagent,
  onUpdate: ((result: SubagentToolResult) => void) | undefined,
  signal: AbortSignal | undefined,
): StatusUpdateHandle {
  let activity = createSubagentToolActivity();
  let stopped = false;
  let refreshing = false;

  const refresh = async () => {
    if (stopped || refreshing) return;

    refreshing = true;
    try {
      const status = await child.socket.status({
        signal,
        timeoutMs: STATUS_UPDATE_TIMEOUT_MS,
      });
      activity = createSubagentToolActivity(status);
      onUpdate?.(createRunningSubagentToolResult(child, activity));
    } catch {
      // Status updates are best-effort UI polish. The terminal result
      // still comes from waitForEnd over the same control socket.
    } finally {
      refreshing = false;
    }
  };

  const timer = setInterval(() => void refresh(), STATUS_UPDATE_INTERVAL_MS);
  timer.unref();

  return {
    refresh,
    activity: () => activity,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

// ── Tool ─────────

/** Creates the foreground subagent tool and child lifecycle manager. */
export function createSubagentTool(options: SubagentToolOptions): {
  definition: SubagentToolDefinition;
  registerPresenter: typeof registerSubagentPresenter;
  stopAll: () => Promise<void>;
} {
  const launcher = selectLauncher();
  const createSubagent = (params: CreateSubagentParams) =>
    options.createSubagent
      ? options.createSubagent(params)
      : Subagent.create(params);
  const allocateTarget = options.allocateModelTarget ?? allocateModelTarget;

  const subagents = new Set<Subagent>();
  const activeContinuations = new Set<string>();

  const stopAll = async () => {
    const children = [...subagents];
    subagents.clear();
    await Promise.allSettled(children.map((child) => child.stop()));
  };

  const definition: SubagentToolDefinition = {
    name: TOOL_NAME,
    label: TOOL_LABEL,
    description: TOOL_DESCRIPTION,
    promptSnippet: PROMPT_SNIPPET,
    promptGuidelines: PROMPT_GUIDELINES,
    parameters: SubagentToolParamsSchema,
    exposure: "model-only",
    executionMode: "parallel",
    renderCall: renderSubagentCall,
    renderResult: renderSubagentResult,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const {agentId} = params;
      const runtime = options.getRuntime();

      if (!runtime) {
        return createInvalidSubagentToolResult(
          "runtime_not_loaded",
          "Agency runtime has not loaded",
        );
      }

      if (runtime.sessionMode.kind === "subagent") {
        return createInvalidSubagentToolResult(
          "subagent_mode_not_allowed",
          "Tool cannot be used when currently running as a subagent",
        );
      }

      const agentsAvailable = runtime.listSubagents();
      const agent = agentsAvailable.find(({id}) => id === agentId);

      if (!agent) {
        return createInvalidSubagentToolResult(
          "subagent_id_not_found",
          unindent`
            Subagent with ID "${agentId}" not found.
            Available subagents: ${agentsAvailable.map((a) => a.id).join(", ") || "none"}
          `,
        );
      }

      const {continuationId} = params;
      if (continuationId && activeContinuations.has(continuationId)) {
        return createInvalidSubagentToolResult(
          "subagent_continuation_active",
          `Subagent continuation "${continuationId}" is already running`,
        );
      }

      let variant: string | undefined;
      let models = agent.settings.models;
      if (!continuationId && params.variant !== undefined) {
        const selectedVariant = Object.hasOwn(
          agent.settings.variants,
          params.variant,
        )
          ? agent.settings.variants[params.variant]
          : undefined;
        if (!selectedVariant) {
          const available = Object.keys(agent.settings.variants);
          return createInvalidSubagentToolResult(
            "subagent_variant_not_found",
            unindent`
              Variant "${params.variant}" not found for subagent "${agentId}".
              Available variants: ${available.join(", ") || "none"}
            `,
          );
        }
        variant = params.variant;
        models = selectedVariant.models;
      }

      let reservedContinuationId = continuationId;
      if (reservedContinuationId) {
        activeContinuations.add(reservedContinuationId);
      }

      let child: Subagent | undefined;
      let modelTarget: AgentModelTarget | undefined;
      let updates: StatusUpdateHandle | undefined;

      const agencyDir = globalAgencyDir();
      const sessionId = ctx.sessionManager.getSessionId();
      const sessionTimestamp =
        ctx.sessionManager.getHeader()?.timestamp ?? new Date().toISOString();
      const group = `${sessionStem(sessionTimestamp)}_${sessionId}`;

      try {
        // Before the pool advances its round-robin cursor.
        const extensions = await resolveExtensionSelection({
          cwd: ctx.cwd,
          agencyExtensionPath: options.agencyExtensionPath,
          replaceInstalledAgency: options.replaceInstalledAgency,
          selection: agent.settings.extensions,
          flags: agent.settings.flags,
          projectTrusted: runtime.projectTrusted,
        });

        modelTarget = continuationId
          ? undefined
          : await allocateTarget({
              agentPath: agent.path,
              models,
              agencyDir,
              variant,
              signal,
            });

        child = await createSubagent({
          cwd: ctx.cwd,
          agent: agent,
          prompt: params.prompt,
          name: params.name ?? agent.id,
          extensions,
          projectTrusted: runtime.projectTrusted,
          agencyDir,
          piAgentDir: path.resolve(getAgentDir()),
          continuationId,
          modelTarget,
          variant,
          group,
          sessionId,
          launcher,
          signal,
        });

        subagents.add(child);
        reservedContinuationId = child.details.continuationId;
        activeContinuations.add(reservedContinuationId);

        updates = startStatusUpdates(child, onUpdate, signal);
        await updates.refresh();

        const {result, usage} = await child.waitForResult({signal});
        for (const record of usage) {
          options.appendUsage?.({kind: "subagent", note: agentId, ...record});
        }
        await updates.refresh();
        const activity = updates.activity();

        return result.status === "completed"
          ? await createCompletedSubagentResult(child, result, activity)
          : createFailedSubagentResult(child, result, activity);
      } catch (cause) {
        if (cause instanceof SubagentContinuationError) {
          return createInvalidSubagentToolResult(
            "subagent_continuation_invalid",
            cause.message,
          );
        }

        const startupDetails =
          cause instanceof SubagentStartupError ||
          cause instanceof SubagentPreparationError
            ? cause.details
            : undefined;
        return createErrorSubagentResult({
          error: cause,
          agentId: agentId,
          invocation: child?.details.invocation ?? startupDetails?.invocation,
          sessionPath:
            child?.details.sessionPath ?? startupDetails?.sessionPath,
          continuationId: child?.details.continuationId ?? continuationId,
          variant,
          modelTarget,
        });
      } finally {
        updates?.stop();
        if (child) subagents.delete(child);
        await child?.stop().catch(() => {});
        if (reservedContinuationId) {
          activeContinuations.delete(reservedContinuationId);
        }
      }
    },
  };

  return {definition, stopAll, registerPresenter: registerSubagentPresenter};
}
