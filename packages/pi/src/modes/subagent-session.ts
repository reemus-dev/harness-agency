import {renameSync, rmSync, writeFileSync} from "node:fs";
import type {AgentMessage} from "@earendil-works/pi-agent-core";
import type {ExtensionContext} from "@earendil-works/pi-coding-agent";
import {
  type ControlActivity,
  type ControlEndEvent,
  type ControlStatus,
  createControlEndEvent,
} from "../session-control/protocol.js";
import {ControlSocketServer} from "../session-control/server.js";
import {errorMessage} from "../utils/errors.js";

/** Construction inputs for a subagent-scoped Pi session wrapper. */
export type SubagentSessionOptions =
  | {
      type: "active";
      agentId: string;
      controlSocketPath: string | undefined;
      endFilePath: string | undefined;
    }
  | {type: "invalid"};

type SubagentCondition =
  | {type: "normal"}
  | {type: "abort_requested"}
  | {type: "render_failed"; errorMessage: string};

type SubagentState =
  | {type: "active"; condition: SubagentCondition}
  | {type: "startup_failed"};

/**
 * Owns subagent lifecycle and socket-observable control state.
 *
 * This Pi-bound layer bridges Agency lifecycle hooks to the Pi-agnostic control
 * socket while enforcing the child-session invariants: sticky startup failure,
 * internal idle tracking, abort latching, and one terminal end event.
 */
export class SubagentSession {
  private server: ControlSocketServer | undefined;
  private idle = true;
  private turns = 0;
  private toolCalls = 0;
  private endEvent: ControlEndEvent | undefined;
  private latestAgentMessages: readonly AgentMessage[] = [];
  private readonly activity: ControlActivity[] = [];
  private state: SubagentState = {
    type: "active",
    condition: {type: "normal"},
  };

  constructor(private readonly options: SubagentSessionOptions) {}

  /** Control-socket status snapshot from the Agency-owned state. */
  status(): ControlStatus {
    if (this.options.type === "invalid") {
      throw new TypeError("Invalid subagent sessions do not expose status");
    }
    const status: ControlStatus = {
      idle: this.idle,
      agentId: this.options.agentId,
      turns: this.turns,
      toolCalls: this.toolCalls,
      activity: this.activity,
    };

    if (this.endEvent) {
      return {...status, endEvent: this.endEvent};
    }

    return status;
  }

  // ── Startup & Shutdown ─────────

  /**
   * Starts the optional control socket for a valid subagent session.
   *
   * The `session_start` context is captured only for best-effort immediate
   * socket abort requests. Reliable abort enforcement still happens at
   * `turn_start`.
   */
  async start(ctx: ExtensionContext) {
    if (this.options.type === "invalid") return;

    const {controlSocketPath} = this.options;
    if (!controlSocketPath) return;

    const server = new ControlSocketServer(controlSocketPath, {
      status: () => this.status(),
      abort: () => this.requestAbort(ctx),
    });

    await server.start();
    this.server = server;
  }

  /** Closes the control socket without emitting a terminal event. */
  async stop() {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await server.close();
  }

  /** Marks startup as failed so future turns abort instead of running plain Pi. */
  failStartup(ctx: ExtensionContext, reason: string) {
    this.state = {type: "startup_failed"};
    reportStartupFailure(ctx, reason);
  }

  // ── Lifecycle ─────────

  /** Marks the child busy for socket status replies. */
  onAgentStart() {
    this.idle = false;
  }

  /** Records a started tool call for live socket status. */
  onToolStart(event: {toolCallId: string; toolName: string; args: unknown}) {
    this.toolCalls++;
    this.activity.push({
      kind: "tool",
      toolCallId: event.toolCallId,
      name: event.toolName,
      args: event.args,
      isError: false,
      isComplete: false,
    });
  }

  onToolEnd(event: {
    type: "tool_execution_end";
    toolCallId: string;
    toolName: string;
    isError: boolean;
    result: unknown;
  }) {
    const entry = this.activity.find(
      (a) => a.kind === "tool" && a.toolCallId === event.toolCallId,
    );
    if (entry?.kind !== "tool") return;
    entry.isComplete = true;
    entry.isError = event.isError;
  }

  /** Records an assistant message's text for live socket status. */
  onMessageEnd(message: AgentMessage) {
    if (message.role !== "assistant") return;

    const text = readAssistantText(message.content);
    if (text.length > 0) {
      this.activity.push({kind: "message", text});
    }
  }

  /** Retains the latest low-level result until Pi settles the run. */
  onAgentEnd(messages: readonly AgentMessage[]) {
    this.latestAgentMessages = messages;
  }

  /** Emits the terminal end event once Pi will not continue automatically. */
  onAgentSettled(aborted = false) {
    this.idle = true;

    if (this.endEvent) return;
    if (this.state.type === "startup_failed") return;

    const {condition} = this.state;
    this.state = {type: "active", condition: {type: "normal"}};

    if (condition.type === "render_failed") {
      this.emitEndEvent(
        createControlEndEvent({
          result: "failed",
          reason: "render_failed",
          errorMessage: condition.errorMessage,
        }),
      );
      return;
    }

    const assistant = this.latestAgentMessages.findLast(
      (message) => message.role === "assistant",
    );
    const stopReason = assistant?.stopReason ?? null;

    if (
      aborted ||
      condition.type === "abort_requested" ||
      stopReason === "aborted"
    ) {
      this.emitEndEvent(
        createControlEndEvent({
          result: "failed",
          reason: "agent_aborted",
          errorMessage: assistant?.errorMessage,
          stopReason,
        }),
      );
      return;
    }

    let endEvent: ControlEndEvent;

    switch (stopReason) {
      case "error": {
        endEvent = createControlEndEvent({
          result: "failed",
          reason: "agent_failed",
          errorMessage: assistant?.errorMessage,
          stopReason,
        });
        break;
      }
      default: {
        endEvent = createControlEndEvent({
          result: "completed",
          reason: "agent_completed",
          stopReason,
          resultText: assistant
            ? readAssistantText(assistant.content)
            : undefined,
        });
        break;
      }
    }

    this.emitEndEvent(endEvent);
  }

  /**
   * Records the prompt render failure for terminal classification at
   * `agent_settled`.
   */
  onRenderFailure(errorMessage: string) {
    if (this.state.type !== "active") return;
    this.state = {
      type: "active",
      condition: {type: "render_failed", errorMessage},
    };
  }

  /**
   * Applies pending abort state at the first reliable Pi abort phase. Returns
   * `true` only when startup failed, and callers should skip any later
   * turn-start handling that could let plain Pi continue.
   */
  onTurnStart(ctx: ExtensionContext): boolean {
    if (this.state.type === "startup_failed") {
      ctx.abort();
      return true;
    }

    this.turns++;

    if (this.state.condition.type === "abort_requested") {
      ctx.abort();
    }

    return false;
  }

  // ── Emit & Abort ─────────

  /** Emits the activation-failed terminal event before fatal startup handling. */
  emitActivationFailed(message: string) {
    this.emitEndEvent(
      createControlEndEvent({
        result: "failed",
        reason: "activation_failed",
        message,
      }),
    );
  }

  /** Enforces the one-terminal-event protocol invariant. */
  private emitEndEvent(event: ControlEndEvent) {
    if (this.endEvent) return;
    this.endEvent = event;
    this.writeEndFile();
    this.server?.emitEvent(event);
  }

  /**
   * Persists the final status before the socket event, so any client that sees
   * the event can rely on the file. A failed write must not withhold the event
   * from a connected parent.
   */
  private writeEndFile() {
    if (this.options.type === "invalid") return;
    const {endFilePath} = this.options;
    if (!endFilePath) return;

    // Rename into place so concurrent readers never see partial JSON.
    const temporaryPath = `${endFilePath}.${process.pid}.tmp`;
    try {
      writeFileSync(temporaryPath, `${JSON.stringify(this.status())}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      renameSync(temporaryPath, endFilePath);
    } catch (cause) {
      try {
        rmSync(temporaryPath, {force: true});
      } catch {
        // Best-effort: cleanup must never withhold the end event.
      }
      console.error(
        `Agency subagent end file write failed: ${errorMessage(cause)}`,
      );
    }
  }

  /** Accepts socket abort requests using immediate and latched abort paths. */
  private requestAbort(ctx: ExtensionContext) {
    if (
      this.state.type === "active" &&
      this.state.condition.type === "normal" &&
      !this.idle
    ) {
      this.state = {type: "active", condition: {type: "abort_requested"}};
    }
    ctx.abort();
  }
}

/** Content blocks of an assistant agent message. */
type AssistantContent = Extract<AgentMessage, {role: "assistant"}>["content"];

/** Concatenates the text blocks of an assistant message's content. */
function readAssistantText(content: AssistantContent): string {
  return content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
}

/** Reports fatal startup failure through UI, stderr, process, and shutdown. */
function reportStartupFailure(ctx: ExtensionContext, reason: string) {
  const msg = `Agency subagent startup failed: ${reason}`;
  ctx.ui.notify(msg, "error");
  console.error(msg);
  process.exitCode = 1;
  ctx.shutdown();
}
