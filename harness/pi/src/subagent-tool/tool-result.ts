import {writeFile} from "node:fs/promises";
import path from "node:path";
import {
  type AgentToolResult,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
} from "@earendil-works/pi-coding-agent";
import type {AgentModelTarget} from "@reemus/harness-agency-core";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {unindent} from "@reemus/harness-agency-core/utils/text";
import type {ControlStatus} from "../session-control/protocol.js";
import type {Subagent, SubagentResult} from "./subagent.js";

export type SubagentToolCall = {
  name: string;
  state: "pending" | "success" | "error";
};
export type SubagentToolActivity = {
  toolCalls: number;
  tools: SubagentToolCall[];
};

export type SubagentToolDetails =
  | {
      status: "invalid_request";
      code: string;
      message: string;
    }
  | {
      status: "running";
      continuationId: string;
      invocation: number;
      agentId: string;
      sessionPath: string;
      controlSocketPath: string;
      toolCalls: number;
      tools: SubagentToolCall[];
      variant?: string;
      model?: string;
      thinking?: AgentModelTarget["thinking"];
    }
  | {
      status: "completed";
      continuationId: string;
      invocation: number;
      agentId: string;
      sessionPath: string;
      toolCalls: number;
      tools: SubagentToolCall[];
      responsePath?: string;
      variant?: string;
      model?: string;
      thinking?: AgentModelTarget["thinking"];
    }
  | {
      status: "failed";
      continuationId: string;
      invocation: number;
      agentId: string;
      sessionPath: string;
      reason: Extract<SubagentResult, {status: "failed"}>["reason"];
      message: string;
      toolCalls: number;
      tools: SubagentToolCall[];
      variant?: string;
      model?: string;
      thinking?: AgentModelTarget["thinking"];
    }
  | {
      status: "error";
      agentId?: string;
      continuationId?: string;
      invocation?: number;
      sessionPath?: string;
      error: unknown;
      message: string;
      variant?: string;
      model?: string;
      thinking?: AgentModelTarget["thinking"];
    };

export type SubagentToolResult = AgentToolResult<SubagentToolDetails>;

const EMPTY_TOOL_ACTIVITY: SubagentToolActivity = {toolCalls: 0, tools: []};

function selectionDetails(subagent: Subagent) {
  return {
    variant: subagent.variant,
    model: subagent.modelTarget?.model,
    thinking: subagent.modelTarget?.thinking,
  };
}

export function createSubagentToolActivity(
  status?: ControlStatus,
): SubagentToolActivity {
  if (!status) return EMPTY_TOOL_ACTIVITY;

  return {
    toolCalls: status.toolCalls,
    tools: status.activity
      .filter((entry) => entry.kind === "tool")
      .map((entry) => {
        let state: "error" | "success" | "pending" = "pending";
        if (entry.isError) {
          state = "error";
        } else if (entry.isComplete) {
          state = "success";
        }
        return {name: entry.name, state};
      }),
  };
}

// ── Results ─────────

export function createInvalidSubagentToolResult(
  code: string,
  message: string,
): SubagentToolResult {
  return {
    content: [{type: "text", text: message}],
    details: {status: "invalid_request", code, message},
    isError: true,
  };
}

export function createRunningSubagentToolResult(
  subagent: Subagent,
  activity: SubagentToolActivity = EMPTY_TOOL_ACTIVITY,
): SubagentToolResult {
  return {
    content: [],
    details: {
      status: "running",
      agentId: subagent.agent.id,
      continuationId: subagent.details.continuationId,
      invocation: subagent.details.invocation,
      sessionPath: subagent.details.sessionPath,
      controlSocketPath: subagent.details.controlSocketPath,
      toolCalls: activity.toolCalls,
      tools: activity.tools,
      ...selectionDetails(subagent),
    },
  };
}

export function createFailedSubagentResult(
  subagent: Subagent,
  result: Extract<SubagentResult, {status: "failed"}>,
  activity: SubagentToolActivity = EMPTY_TOOL_ACTIVITY,
): SubagentToolResult {
  const message = result.errorMessage ?? `Subagent ${subagent.agent.id} failed`;

  const text = unindent`
    Subagent run failed:
      - Agent ID: ${subagent.agent.id}
      - Continuation ID: ${subagent.details.continuationId}
      - Invocation: ${subagent.details.invocation}
      - Message: ${message}
      - Reason: ${result.reason}
      - Error Message: ${result.errorMessage ?? "none"}
  `;

  return {
    content: [{type: "text", text: text}],
    details: {
      status: "failed",
      agentId: subagent.agent.id,
      continuationId: subagent.details.continuationId,
      invocation: subagent.details.invocation,
      sessionPath: subagent.details.sessionPath,
      reason: result.reason,
      message,
      toolCalls: activity.toolCalls,
      tools: activity.tools,
      ...selectionDetails(subagent),
    },
    isError: true,
  };
}

export function createErrorSubagentResult(params: {
  agentId?: string;
  continuationId?: string;
  invocation?: number;
  sessionPath?: string;
  variant?: string;
  modelTarget?: AgentModelTarget;
  error: unknown;
}): SubagentToolResult {
  const {
    agentId,
    continuationId,
    invocation,
    sessionPath,
    variant,
    modelTarget,
    error,
  } = params;

  const message = errorMessage(error);

  const lines = [`Error running subagent: ${agentId}`];
  if (continuationId) {
    lines.push(`  - Continuation ID: ${continuationId}`);
  }
  if (invocation !== undefined) {
    lines.push(`  - Invocation: ${invocation}`);
  }
  if (sessionPath) {
    lines.push(`  - Session path: ${sessionPath}`);
  }
  lines.push(`  - Error: ${message}`);
  const text = lines.join("\n");

  return {
    content: [{type: "text", text: text}],
    details: {
      status: "error",
      model: modelTarget?.model,
      thinking: modelTarget?.thinking,
      agentId,
      continuationId,
      invocation,
      sessionPath,
      error,
      message,
      variant,
    },
    isError: true,
  };
}

// ── Result: Completed ─────────

export async function createCompletedSubagentResult(
  subagent: Subagent,
  result: Extract<SubagentResult, {status: "completed"}>,
  activity: SubagentToolActivity = EMPTY_TOOL_ACTIVITY,
): Promise<SubagentToolResult> {
  const response =
    result.resultText?.trim() ||
    `Subagent ${subagent.agent.id} completed without a response`;

  const responseLines = response.split("\n").length;
  const responseBytes = Buffer.byteLength(response, "utf8");

  const details: Extract<SubagentToolDetails, {status: "completed"}> = {
    status: "completed",
    agentId: subagent.agent.id,
    continuationId: subagent.details.continuationId,
    invocation: subagent.details.invocation,
    sessionPath: subagent.details.sessionPath,
    toolCalls: activity.toolCalls,
    tools: activity.tools,
    ...selectionDetails(subagent),
  };

  // Too large to include in tool result, write to file
  if (responseLines > DEFAULT_MAX_LINES || responseBytes > DEFAULT_MAX_BYTES) {
    const responsePath = path.join(
      subagent.details.dir,
      `response-${subagent.details.invocation}.md`,
    );
    details.responsePath = responsePath;

    await writeFile(responsePath, response, "utf8");
    const text = unindent`
      Subagent completed:
        - Continuation ID: ${subagent.details.continuationId}
        - Invocation: ${subagent.details.invocation}

      Response was too large to include in this tool result.
      Read the full response here if needed: \`${responsePath}\`.
    `;

    return {
      details,
      content: [{type: "text", text}],
    };
  }

  const text = `${response}\n\n---\nContinuation ID: ${subagent.details.continuationId}\nInvocation: ${subagent.details.invocation}`;

  return {
    details,
    content: [{type: "text", text}],
  };
}
