/** Coarse projection of the latest useful state in a Pi session file. */
export type SessionMonitorState =
  | SessionMonitorInitializing
  | SessionMonitorRunning
  | SessionMonitorFinished;

/** The monitor has not observed enough session data to infer a turn state. */
export type SessionMonitorInitializing = {
  kind: "initializing";
  reason: "missing_file" | "empty_file" | "no_messages";
};

/** The latest observed turn is waiting on model output or tool work. */
export type SessionMonitorRunning = {
  kind: "running";
  activity: "assistant" | "tool" | "unknown";
  pendingToolCalls: MonitoredToolCall[];
};

/** Latest-turn outcome, not child process termination. */
export type SessionMonitorFinished = {
  kind: "finished";
  outcome: "completed" | "error" | "aborted";
  stopReason: string | null;
  errorMessage?: string;
};

/** Tool call from the latest assistant message with no observed result yet. */
export type MonitoredToolCall = {
  id: string;
  name: string;
};

/** Recoverable issue from one session JSONL line. */
export type SessionLineError = {
  lineNumber: number;
  message: string;
  line?: string;
};

/** Current in-memory monitor projection for one session file. */
export type SessionMonitorSnapshot = {
  sessionPath: string;
  exists: boolean;
  entryCount: number;
  messageCount: number;
  /** `undefined` means unseen, `null` means explicit Default Pi selection. */
  agentId?: string | null;
  state: SessionMonitorState;
  lastAssistantText?: string;
  lineErrors: SessionLineError[];
};

/** Parsed complete JSONL lines plus recoverable line-level failures. */
export type ParsedSessionFile = {
  entries: MonitoredSessionEntry[];
  lineErrors: SessionLineError[];
};

/** Minimal structural subset of Pi session entries needed by the monitor. */
export type MonitoredSessionEntry =
  | MonitoredMessageEntry
  | MonitoredCustomEntry
  | MonitoredUnknownEntry;

export type MonitoredMessageEntry = {
  type: "message";
  message: MonitoredMessage;
};

export type MonitoredCustomEntry = {
  type: "custom";
  customType: string;
  data?: unknown;
};

export type MonitoredUnknownEntry = {
  type: "unknown";
  rawType?: string;
};

/** Minimal structural subset of Pi messages needed for state derivation. */
export type MonitoredMessage =
  | MonitoredUserMessage
  | MonitoredAssistantMessage
  | MonitoredToolResultMessage;

export type MonitoredUserMessage = {
  role: "user";
};

export type MonitoredAssistantMessage = {
  role: "assistant";
  content: MonitoredAssistantContent[];
  stopReason?: string;
  errorMessage?: string;
};

export type MonitoredToolResultMessage = {
  role: "toolResult";
  toolCallId: string;
  toolName?: string;
  isError?: boolean;
};

export type MonitoredAssistantContent =
  | MonitoredTextContent
  | MonitoredToolCallContent
  | MonitoredUnknownContent;

export type MonitoredTextContent = {
  type: "text";
  text: string;
};

export type MonitoredToolCallContent = {
  type: "toolCall";
  id: string;
  name: string;
};

export type MonitoredUnknownContent = {
  type: "unknown";
  rawType?: string;
};
