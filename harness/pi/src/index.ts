import type {
  ExtensionAPI,
  ExtensionContext,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import type {AgentPromptSources} from "@reemus/harness-agency-core";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {agencySessionsRoot} from "./constants.js";
import {createPrimaryMode} from "./modes/primary-activation.js";
import {createSubagentMode} from "./modes/subagent-activation.js";
import {SubagentSession} from "./modes/subagent-session.js";
import {subagentAgency} from "./package-dir.js";
import {sessionProjectTrusted} from "./project-trust.js";
import {orderPromptSections} from "./prompt/layout.js";
import {registerContextCommand} from "./session/cmds/context.js";
import {RELOAD_COMMAND_NAME} from "./session/cmds/names.js";
import {registerResourcesCommand} from "./session/cmds/resources.js";
import {registerSelectControls} from "./session/cmds/select.js";
import {registerSystemPromptCommands} from "./session/cmds/system-prompt.js";
import {
  type ContextFileObserver,
  observeContextFiles,
} from "./session/inspection/context-files.js";
import {
  type AgencyModeConfig,
  type AgencyPrimaryModeConfig,
  type AgencySubagentModeConfig,
  resolveAgencyModeConfig,
} from "./session/mode.js";
import {AgentRuntime} from "./session/runtime.js";
import {pruneAgencySessions} from "./subagent-tool/prune.js";
import {
  createSubagentTool,
  type SubagentToolDefinition,
} from "./subagent-tool/tool.js";

/** Tracks if an error occurred during system prompt rendering. */
let systemPromptRenderingFailed = false;

// ── Runtime ─────────

let runtime: AgentRuntime | undefined;

/**
 * Builds the runtime for the resolved mode, wiring in that mode's activation
 * path.
 */
async function createRuntime(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  modeConfig: AgencyModeConfig,
  projectTrusted: boolean,
  sessionStartReason?: SessionStartEvent["reason"],
): Promise<AgentRuntime> {
  const mode =
    modeConfig.kind === "primary"
      ? createPrimaryMode(modeConfig, sessionStartReason)
      : createSubagentMode(modeConfig);

  return AgentRuntime.create({pi, ctx, mode, projectTrusted});
}

/** Reload the Agency extension config. */
async function reloadRuntimeCommand(pi: ExtensionAPI, ctx: ExtensionContext) {
  if (!ctx.isIdle()) {
    ctx.ui.notify("Agency reload requires session to be idle", "warning");
    return;
  }

  try {
    if (runtime) {
      await runtime.reload(ctx);
      ctx.ui.notify("Agency reloaded");
      return;
    }

    const mode = resolveAgencyModeConfig(process.env);

    if (mode.kind === "subagent-invalid") {
      subagent = new SubagentSession({type: "invalid"});
      subagent.failStartup(ctx, mode.reason);
      return;
    }

    const projectTrusted = sessionProjectTrusted(ctx, {
      argv: process.argv.slice(2),
      followRecord: true,
    });
    runtime = await createRuntime(pi, ctx, mode, projectTrusted);
    ctx.ui.notify("Agency re-initialized");
  } catch (cause) {
    const errMsg = errorMessage(cause);
    const msg = `Agency reload error:\n${errMsg}`;
    ctx.ui.notify(msg, "warning");
  }
}

// ── Mode: Primary ─────────

async function startPrimarySession(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  mode: AgencyPrimaryModeConfig,
  projectTrusted: boolean,
  sessionStartReason: SessionStartEvent["reason"],
  subagentToolDefinition: SubagentToolDefinition,
) {
  // Finish pruning before the tool can continue a session so cleanup cannot
  // authorize deletion from stale mtime and race a new invocation.
  await pruneAgencySessions({
    sessionsRoot: agencySessionsRoot(),
    now: Date.now(),
  }).catch(() => {});

  pi.registerTool(subagentToolDefinition);

  try {
    runtime = await createRuntime(
      pi,
      ctx,
      mode,
      projectTrusted,
      sessionStartReason,
    );
  } catch (cause) {
    // Primary mode: config errors never fatal
    ctx.ui.notify(`Agency config error:\n${errorMessage(cause)}`, "warning");
  }
}

// ── Mode: Subagent ─────────

let subagent: SubagentSession | undefined;

async function startSubagentSession(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  mode: AgencySubagentModeConfig,
  projectTrusted: boolean,
) {
  subagent = new SubagentSession({
    type: "active",
    agentId: mode.agentId,
    controlSocketPath: mode.controlSocketPath,
    endFilePath: mode.endFilePath,
    sendPrompt: (prompt) => pi.sendUserMessage(prompt),
  });

  try {
    await subagent.start(ctx);
  } catch (cause) {
    subagent.failStartup(ctx, errorMessage(cause));
    return;
  }

  try {
    runtime = await createRuntime(pi, ctx, mode, projectTrusted);
  } catch (cause) {
    const errMsg = errorMessage(cause);

    // A subagent must never silently run as plain Pi: any failure
    // to activate its definition ends the session.
    subagent.emitActivationFailed(errMsg);
    subagent.failStartup(ctx, errMsg);
  }
}

function startInvalidSubagent(ctx: ExtensionContext, reason: string) {
  subagent = new SubagentSession({type: "invalid"});
  subagent.failStartup(ctx, reason);
}

async function stopSubagentSession() {
  const session = subagent;
  subagent = undefined;
  if (!session) return;
  await session.stop();
}

// ── Main ─────────

/** Registers Agency commands and lifecycle hooks. */
export default function activate(pi: ExtensionAPI): void {
  const recordPromptSource = registerContextCommand(pi, () => runtime);
  const contextFiles = observeContextFiles(pi);
  registerLifecycle(pi, (source) => {
    recordPromptSource(source);
    contextFiles.recordRender(source);
  });
  registerCommandsAndKeybinds(pi, contextFiles);
}

function registerLifecycle(
  pi: ExtensionAPI,
  onRendered: (source: AgentPromptSources) => void,
) {
  const subagentTool = createSubagentTool({
    getRuntime: () => runtime,
    ...subagentAgency(),
    // [UNTIL] The peer floor reaches Pi 1.8.0, which added `pi.appendUsage`.
    ...("appendUsage" in pi && {
      appendUsage: (record) => pi.appendUsage(record),
    }),
  });

  pi.events.on("presentable:register:v1", (payload) => {
    // Presentable may run first. Check the mode without claiming a child run.
    if (resolveAgencyModeConfig({...process.env}).kind === "primary") {
      subagentTool.registerPresenter(payload);
    }
  });

  let sectionOrder: readonly string[] = [];

  //# On session start:
  // - resolve the mode (primary/subagent)
  // - create the runtime
  pi.on("session_start", async (event, ctx) => {
    const argv = process.argv.slice(2);
    const mode = resolveAgencyModeConfig(process.env, argv);
    const projectTrusted = sessionProjectTrusted(ctx, {
      argv,
      followRecord: mode.kind !== "primary" || event.reason !== "startup",
    });

    // Resume/Fork/New replaces the runtime and subagent session,
    // failed re-creation must not leave stale state behind.
    runtime = undefined;
    sectionOrder = [];
    await stopSubagentSession();

    switch (mode.kind) {
      case "subagent-invalid": {
        startInvalidSubagent(ctx, mode.reason);
        return;
      }
      case "subagent": {
        await startSubagentSession(pi, ctx, mode, projectTrusted);
        return;
      }
      case "primary": {
        await startPrimarySession(
          pi,
          ctx,
          mode,
          projectTrusted,
          event.reason,
          subagentTool.definition,
        );
        return;
      }
      default: {
        mode satisfies never;
        throw new TypeError(`Unhandled mode: ${(mode as {kind: string}).kind}`);
      }
    }
  });

  // Pi discovers resources only after every extension's `session_start`
  // handler has finished, so a subagent's task released here waits for the
  // other extensions' startup.
  // [UNTIL] Pi emits an event once session startup completes.
  pi.on("resources_discover", () => {
    subagent?.markReady();
  });

  pi.on("session_shutdown", async () => {
    await subagentTool.stopAll();
    await stopSubagentSession();
  });

  // A compaction that a prompt triggers, not one a user asked for.
  pi.on("session_before_compact", (event) => {
    if (event.reason !== "manual") subagent?.onRunStarting();
  });

  pi.on("agent_start", () => {
    subagent?.onAgentStart();
  });

  pi.on("agent_end", (event) => {
    subagent?.onAgentEnd(event.messages);
  });

  pi.on("agent_settled", (event) => {
    subagent?.onAgentSettled(event.aborted);
  });

  pi.on("tool_execution_start", (event) => {
    subagent?.onToolStart(event);
  });

  pi.on("tool_execution_end", (event) => {
    subagent?.onToolEnd(event);
  });

  pi.on("message_end", (event) => {
    subagent?.onMessageEnd(event.message);
  });

  //# Before agent start:
  // - check if any active agent is set
  // - render the active agent's system prompt
  pi.on("before_agent_start", async (event, ctx) => {
    // The task is a user message, so a run an extension starts is not it.
    if (event.messageType === "user") subagent?.onRunStarting();
    systemPromptRenderingFailed = false;
    sectionOrder = [];
    if (!runtime) return;

    try {
      const rendered = await runtime.renderActiveAgentSystemPrompt({
        ctx,
        systemPromptOptions: event.systemPromptOptions,
        onRendered,
      });

      // No active agent: leave Pi's own prompt untouched.
      if (!rendered) return;

      const {systemPromptOptions, sectionOrder: renderedSectionOrder} =
        rendered;

      sectionOrder = renderedSectionOrder;

      event.systemPromptOptions.customPrompt = systemPromptOptions.customPrompt;
      event.systemPromptOptions.skills = systemPromptOptions.skills;
      Object.assign(
        event.systemPromptOptions.sections,
        systemPromptOptions.sections,
      );
    } catch (cause) {
      // If an issue occurs with rendering the system prompt, canceling
      // required aborting in `turn_start`. Trying to do that here results in
      // silently dropping the agent's prompt and using Pi's defaults:
      // - Throwing here doesn't abort the turn
      // - Calling `ctx.abort()` is a no-op
      systemPromptRenderingFailed = true;

      const errMsg = errorMessage(cause);
      subagent?.onRenderFailure(errMsg);

      const msg = [
        `Agency prompt rendering error: ${errMsg}`,
        `Aborting the turn. Fix the template, then run /${RELOAD_COMMAND_NAME}.`,
      ].join("\n\n");
      ctx.ui.notify(msg, "error");
    }
  });

  pi.on("context_with_system", (event) => {
    const head = event.messages[0];
    if (
      sectionOrder.length === 0 ||
      head?.role !== "system" ||
      !head.sections
    ) {
      return;
    }

    return {
      messages: [
        {...head, sections: orderPromptSections(head.sections, sectionOrder)},
        ...event.messages.slice(1),
      ],
    };
  });

  //# On turn start (abort):
  // - check if subagent startup failed
  // - check if system prompt rendering failed
  // Aborting must take place in `turn_start` to actually abort
  pi.on("turn_start", async (_event, ctx) => {
    if (subagent?.onTurnStart(ctx)) return;

    if (!systemPromptRenderingFailed) return;
    systemPromptRenderingFailed = false;
    ctx.abort();
  });
}

function registerCommandsAndKeybinds(
  pi: ExtensionAPI,
  contextFiles: ContextFileObserver,
) {
  registerSelectControls(pi, () => runtime);
  registerSystemPromptCommands(pi, () => runtime);
  registerResourcesCommand(pi, () => runtime, contextFiles);

  pi.registerShortcut("alt+shift+l", {
    description: "Reload Agency agents and system prompt",
    handler: async (ctx) => reloadRuntimeCommand(pi, ctx),
  });

  pi.registerCommand(RELOAD_COMMAND_NAME, {
    description: "Reload Agency agents and system prompt",
    handler: async (_args, ctx) => reloadRuntimeCommand(pi, ctx),
  });
}
