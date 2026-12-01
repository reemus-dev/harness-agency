import {
  ACTIVE_AGENT_SELECTION_DATA_VERSION,
  ACTIVE_AGENT_SELECTION_ENTRY_TYPE,
} from "../constants.js";
import {isRecord} from "../utils/guards.js";
import type {
  MonitoredAssistantMessage,
  MonitoredMessage,
  MonitoredSessionEntry,
  MonitoredToolCall,
  ParsedSessionFile,
  SessionMonitorSnapshot,
  SessionMonitorState,
} from "./types.js";

/** Projects parsed session entries into the latest monitor snapshot. */
export function projectSessionSnapshot(params: {
  sessionPath: string;
  exists: boolean;
  parsed: ParsedSessionFile;
}): SessionMonitorSnapshot {
  const messages = collectMessages(params.parsed.entries);

  return {
    sessionPath: params.sessionPath,
    exists: params.exists,
    entryCount: params.parsed.entries.length,
    messageCount: messages.length,
    agentId: readLatestAgentId(params.parsed.entries),
    state: projectState({
      exists: params.exists,
      entryCount: params.parsed.entries.length,
      lineErrorCount: params.parsed.lineErrors.length,
      messages,
    }),
    lastAssistantText: readLastAssistantText(messages),
    lineErrors: params.parsed.lineErrors,
  };
}

function projectState(params: {
  exists: boolean;
  entryCount: number;
  lineErrorCount: number;
  messages: MonitoredMessage[];
}): SessionMonitorState {
  if (!params.exists) {
    return {kind: "initializing", reason: "missing_file"};
  }

  if (params.entryCount === 0 && params.lineErrorCount === 0) {
    return {kind: "initializing", reason: "empty_file"};
  }

  const latest = params.messages.at(-1);
  if (!latest) {
    return {kind: "initializing", reason: "no_messages"};
  }

  switch (latest.role) {
    case "user": {
      return {kind: "running", activity: "assistant", pendingToolCalls: []};
    }
    case "toolResult": {
      return projectToolResultTailState(params.messages);
    }
    case "assistant": {
      return projectAssistantState(latest);
    }
  }

  const _exhaustive: never = latest;
  throw new TypeError(`Unhandled message role: ${JSON.stringify(_exhaustive)}`);
}

function projectToolResultTailState(
  messages: MonitoredMessage[],
): SessionMonitorState {
  const latestToolUse = readLatestAssistantToolUse(messages);
  if (!latestToolUse) {
    return {kind: "running", activity: "assistant", pendingToolCalls: []};
  }

  const pendingToolCalls = readPendingToolCalls(
    latestToolUse.assistant,
    latestToolUse.completedToolCallIds,
  );
  if (pendingToolCalls.length > 0) {
    return {kind: "running", activity: "tool", pendingToolCalls};
  }

  return {kind: "running", activity: "assistant", pendingToolCalls: []};
}

function projectAssistantState(
  assistant: MonitoredAssistantMessage,
): SessionMonitorState {
  const pendingToolCalls = readPendingToolCalls(assistant, []);
  if (pendingToolCalls.length > 0) {
    return {kind: "running", activity: "tool", pendingToolCalls};
  }

  if (assistant.stopReason === "toolUse") {
    return {kind: "running", activity: "unknown", pendingToolCalls: []};
  }

  return {
    kind: "finished",
    outcome: readOutcome(assistant.stopReason),
    stopReason: assistant.stopReason ?? null,
    errorMessage: assistant.errorMessage,
  };
}

function readLatestAssistantToolUse(messages: MonitoredMessage[]) {
  const completedToolCallIds: string[] = [];

  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message) continue;

    if (message.role === "toolResult") {
      completedToolCallIds.push(message.toolCallId);
      continue;
    }

    if (message.role !== "assistant") continue;
    if (message.stopReason !== "toolUse") return;

    return {assistant: message, completedToolCallIds};
  }

  return;
}

function readPendingToolCalls(
  assistant: MonitoredAssistantMessage,
  completedToolCallIds: string[],
): MonitoredToolCall[] {
  const completed = new Set(completedToolCallIds);

  return assistant.content.flatMap((content): MonitoredToolCall[] => {
    if (content.type !== "toolCall") return [];
    if (completed.has(content.id)) return [];
    return [{id: content.id, name: content.name}];
  });
}

function readOutcome(
  stopReason: string | undefined,
): "completed" | "error" | "aborted" {
  switch (stopReason) {
    case "error": {
      return "error";
    }
    case "aborted": {
      return "aborted";
    }
    default: {
      return "completed";
    }
  }
}

function collectMessages(entries: MonitoredSessionEntry[]) {
  return entries.flatMap((entry): MonitoredMessage[] => {
    if (entry.type !== "message") return [];
    return [entry.message];
  });
}

function readLatestAgentId(entries: MonitoredSessionEntry[]) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.type !== "custom") continue;
    if (entry.customType !== ACTIVE_AGENT_SELECTION_ENTRY_TYPE) continue;
    if (!isRecord(entry.data)) continue;
    if (entry.data.v !== ACTIVE_AGENT_SELECTION_DATA_VERSION) continue;
    const agentId = entry.data.agentId;
    if (agentId === null || typeof agentId === "string") return agentId;
  }

  return;
}

function readLastAssistantText(messages: MonitoredMessage[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== "assistant") continue;

    const text = message.content
      .filter((content) => content.type === "text")
      .map((content) => content.text)
      .join("");

    if (text.length > 0) return text;
  }

  return;
}
