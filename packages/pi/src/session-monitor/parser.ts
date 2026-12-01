import {isRecord} from "../utils/guards.js";
import type {
  MonitoredAssistantContent,
  MonitoredAssistantMessage,
  MonitoredCustomEntry,
  MonitoredMessage,
  MonitoredSessionEntry,
  MonitoredToolResultMessage,
  ParsedSessionFile,
  SessionLineError,
} from "./types.js";

/** Parses complete Pi session JSONL lines without throwing. */
export function parseSessionLines(
  lines: string[],
  options: {startLineNumber?: number} = {},
): ParsedSessionFile {
  const entries: MonitoredSessionEntry[] = [];
  const lineErrors: SessionLineError[] = [];
  const startLineNumber = options.startLineNumber ?? 1;

  lines.forEach((line, index) => {
    const lineNumber = startLineNumber + index;
    if (line.trim() === "") return;

    const parsed = parseSessionLine(line, lineNumber);
    if (parsed.ok) {
      entries.push(parsed.entry);
      return;
    }

    lineErrors.push(parsed.error);
  });

  return {entries, lineErrors};
}

/** Parses JSONL text as complete lines. */
export function parseSessionText(text: string): ParsedSessionFile {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return parseSessionLines(lines);
}

type ParseLineResult =
  | {ok: true; entry: MonitoredSessionEntry}
  | {ok: false; error: SessionLineError};

function parseSessionLine(line: string, lineNumber: number): ParseLineResult {
  let value: unknown;
  try {
    value = JSON.parse(stripTrailingCarriageReturn(line));
  } catch {
    return lineError(lineNumber, "Malformed JSON", line);
  }

  if (!isRecord(value)) {
    return lineError(lineNumber, "Session entry must be an object", line);
  }

  const rawType = value.type;
  if (typeof rawType !== "string") {
    return lineError(lineNumber, "Session entry type must be a string", line);
  }

  switch (rawType) {
    case "message": {
      return parseMessageEntry(value, lineNumber, line);
    }
    case "custom": {
      return parseCustomEntry(value);
    }
    default: {
      return {ok: true, entry: {type: "unknown", rawType}};
    }
  }
}

function parseMessageEntry(
  value: Record<string, unknown>,
  lineNumber: number,
  line: string,
): ParseLineResult {
  const message = parseMessage(value.message);
  if (!message) {
    return lineError(
      lineNumber,
      "Session message entry is not recognized",
      line,
    );
  }

  return {ok: true, entry: {type: "message", message}};
}

function parseCustomEntry(value: Record<string, unknown>): ParseLineResult {
  const customType = value.customType;
  const entry: MonitoredCustomEntry = {
    type: "custom",
    customType: typeof customType === "string" ? customType : "",
    data: value.data,
  };
  return {ok: true, entry};
}

function parseMessage(value: unknown): MonitoredMessage | undefined {
  if (!isRecord(value)) return;

  switch (value.role) {
    case "user": {
      return {role: "user"};
    }
    case "assistant": {
      return parseAssistantMessage(value);
    }
    case "toolResult": {
      return parseToolResultMessage(value);
    }
    default: {
      return;
    }
  }
}

function parseAssistantMessage(
  value: Record<string, unknown>,
): MonitoredAssistantMessage {
  return {
    role: "assistant",
    content: parseAssistantContent(value.content),
    stopReason:
      typeof value.stopReason === "string" ? value.stopReason : undefined,
    errorMessage:
      typeof value.errorMessage === "string" ? value.errorMessage : undefined,
  };
}

function parseToolResultMessage(
  value: Record<string, unknown>,
): MonitoredToolResultMessage | undefined {
  if (typeof value.toolCallId !== "string") return;

  return {
    role: "toolResult",
    toolCallId: value.toolCallId,
    toolName: typeof value.toolName === "string" ? value.toolName : undefined,
    isError: typeof value.isError === "boolean" ? value.isError : undefined,
  };
}

function parseAssistantContent(value: unknown): MonitoredAssistantContent[] {
  if (!Array.isArray(value)) return [];

  return value.map((item): MonitoredAssistantContent => {
    if (!isRecord(item)) return {type: "unknown"};

    switch (item.type) {
      case "text": {
        return {
          type: "text",
          text: typeof item.text === "string" ? item.text : "",
        };
      }
      case "toolCall": {
        if (typeof item.id === "string" && typeof item.name === "string") {
          return {type: "toolCall", id: item.id, name: item.name};
        }
        return {type: "unknown", rawType: "toolCall"};
      }
      default: {
        return {type: "unknown", rawType: readRawType(item.type)};
      }
    }
  });
}

function readRawType(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function lineError(
  lineNumber: number,
  message: string,
  line: string,
): ParseLineResult {
  return {ok: false, error: {lineNumber, message, line}};
}

function stripTrailingCarriageReturn(line: string) {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
