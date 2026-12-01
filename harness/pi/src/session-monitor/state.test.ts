import {readFile} from "node:fs/promises";
import {describe, expect, test} from "vitest";
import {parseSessionText} from "./parser.js";
import {projectSessionSnapshot} from "./state.js";
import type {MonitoredSessionEntry, ParsedSessionFile} from "./types.js";

const SESSION_PATH = "/tmp/child-session.jsonl";

describe("session monitor state projection", () => {
  test("initializes for missing, empty, and message-less files", () => {
    expect(snapshot({exists: false, entries: []}).state).toEqual({
      kind: "initializing",
      reason: "missing_file",
    });

    expect(snapshot({entries: []}).state).toEqual({
      kind: "initializing",
      reason: "empty_file",
    });

    expect(
      snapshot({entries: [{type: "unknown", rawType: "compaction"}]}).state,
    ).toEqual({
      kind: "initializing",
      reason: "no_messages",
    });
  });

  test("projects user and tool result tails as waiting for assistant", () => {
    expect(snapshot({entries: [userEntry()]}).state).toEqual({
      kind: "running",
      activity: "assistant",
      pendingToolCalls: [],
    });

    expect(snapshot({entries: [toolResultEntry("tool-1")]}).state).toEqual({
      kind: "running",
      activity: "assistant",
      pendingToolCalls: [],
    });
  });

  test("projects assistant tool calls with missing results as tool activity", () => {
    expect(
      snapshot({entries: [assistantToolCallEntry("tool-1", "read")]}).state,
    ).toEqual({
      kind: "running",
      activity: "tool",
      pendingToolCalls: [{id: "tool-1", name: "read"}],
    });
  });

  test("keeps waiting on tools when a result batch is only partially appended", () => {
    expect(
      snapshot({
        entries: [
          assistantToolCallEntry([
            {id: "tool-1", name: "read"},
            {id: "tool-2", name: "grep"},
          ]),
          toolResultEntry("tool-1"),
        ],
      }).state,
    ).toEqual({
      kind: "running",
      activity: "tool",
      pendingToolCalls: [{id: "tool-2", name: "grep"}],
    });
  });

  test("projects toolUse without tool-call details as unknown running activity", () => {
    expect(
      snapshot({
        entries: [assistantEntry({content: [], stopReason: "toolUse"})],
      }).state,
    ).toEqual({
      kind: "running",
      activity: "unknown",
      pendingToolCalls: [],
    });
  });

  test("projects settled assistant outcomes", () => {
    expect(
      snapshot({entries: [assistantEntry({stopReason: "stop"})]}).state,
    ).toEqual({
      kind: "finished",
      outcome: "completed",
      stopReason: "stop",
      errorMessage: undefined,
    });

    expect(
      snapshot({
        entries: [
          assistantEntry({stopReason: "error", errorMessage: "model failed"}),
        ],
      }).state,
    ).toEqual({
      kind: "finished",
      outcome: "error",
      stopReason: "error",
      errorMessage: "model failed",
    });

    expect(
      snapshot({entries: [assistantEntry({stopReason: "aborted"})]}).state,
    ).toEqual({
      kind: "finished",
      outcome: "aborted",
      stopReason: "aborted",
      errorMessage: undefined,
    });
  });

  test("projects from flat file order and finished is non-sticky", () => {
    const firstTurn = snapshot({
      entries: [userEntry(), assistantEntry({stopReason: "stop"})],
    });
    expect(firstTurn.state).toMatchObject({kind: "finished"});

    const secondTurn = snapshot({
      entries: [userEntry(), assistantEntry({stopReason: "stop"}), userEntry()],
    });
    expect(secondTurn.state).toEqual({
      kind: "running",
      activity: "assistant",
      pendingToolCalls: [],
    });
  });

  test("ignores branch parentIds and projects latest file order", () => {
    const text = [
      jsonLine(
        messageEntry({id: "root", parentId: null, message: {role: "user"}}),
      ),
      jsonLine(
        messageEntry({
          id: "branch-a",
          parentId: "root",
          message: {
            role: "assistant",
            content: [{type: "text", text: "Branch A done"}],
            stopReason: "stop",
          },
        }),
      ),
      jsonLine(
        messageEntry({
          id: "branch-b",
          parentId: "root",
          message: {role: "user"},
        }),
      ),
    ].join("\n");

    expect(
      projectSessionSnapshot({
        sessionPath: SESSION_PATH,
        exists: true,
        parsed: parseSessionText(text),
      }).state,
    ).toEqual({
      kind: "running",
      activity: "assistant",
      pendingToolCalls: [],
    });
  });

  test("recognizes latest valid active-agent custom entry structurally", () => {
    expect(
      snapshot({
        entries: [
          customEntry("agency:active-agent", {v: 1, agentId: "scout"}),
          customEntry("agency:active-agent", {v: 1, agentId: null}),
          customEntry("agency:active-agent", {v: 2, agentId: "ignored"}),
          userEntry(),
        ],
      }).agentId,
    ).toBeNull();
  });

  test("projects a real-session-style tool cycle fixture", async () => {
    const text = await readFile(
      new URL("fixtures/session-tool-cycle.jsonl", import.meta.url),
      "utf8",
    );

    const result = projectSessionSnapshot({
      sessionPath: SESSION_PATH,
      exists: true,
      parsed: parseSessionText(text),
    });

    expect(result).toMatchObject({
      agentId: "scout",
      entryCount: 8,
      messageCount: 5,
      lastAssistantText: "The README and package manifest were inspected.",
      state: {
        kind: "finished",
        outcome: "completed",
        stopReason: "stop",
      },
    });
  });

  test("reports malformed-only existing files as no messages", () => {
    const result = projectSessionSnapshot({
      sessionPath: SESSION_PATH,
      exists: true,
      parsed: parseSessionText("not json"),
    });

    expect(result).toMatchObject({
      entryCount: 0,
      lineErrors: [
        {lineNumber: 1, message: "Malformed JSON", line: "not json"},
      ],
      state: {kind: "initializing", reason: "no_messages"},
    });
  });

  test("includes counts, line errors, and last assistant text", () => {
    const result = snapshot({
      entries: [
        userEntry(),
        assistantEntry({
          content: [
            {type: "text", text: "Hello"},
            {type: "text", text: " world"},
          ],
          stopReason: "stop",
        }),
      ],
      lineErrors: [{lineNumber: 3, message: "Malformed JSON", line: "{"}],
    });

    expect(result).toMatchObject({
      sessionPath: SESSION_PATH,
      exists: true,
      entryCount: 2,
      messageCount: 2,
      lastAssistantText: "Hello world",
      lineErrors: [{lineNumber: 3, message: "Malformed JSON", line: "{"}],
    });
  });
});

function snapshot(params: {
  exists?: boolean;
  entries: MonitoredSessionEntry[];
  lineErrors?: ParsedSessionFile["lineErrors"];
}) {
  return projectSessionSnapshot({
    sessionPath: SESSION_PATH,
    exists: params.exists ?? true,
    parsed: {
      entries: params.entries,
      lineErrors: params.lineErrors ?? [],
    },
  });
}

function userEntry(): MonitoredSessionEntry {
  return {type: "message", message: {role: "user"}};
}

function toolResultEntry(toolCallId: string): MonitoredSessionEntry {
  return {type: "message", message: {role: "toolResult", toolCallId}};
}

function assistantEntry(params: {
  content?: Array<{type: "text"; text: string}>;
  stopReason?: string;
  errorMessage?: string;
}): MonitoredSessionEntry {
  return {
    type: "message",
    message: {
      role: "assistant",
      content: params.content ?? [],
      stopReason: params.stopReason,
      errorMessage: params.errorMessage,
    },
  };
}

function assistantToolCallEntry(
  id: string,
  name: string,
): MonitoredSessionEntry;
function assistantToolCallEntry(
  toolCalls: Array<{id: string; name: string}>,
): MonitoredSessionEntry;
function assistantToolCallEntry(
  idOrToolCalls: string | Array<{id: string; name: string}>,
  name?: string,
): MonitoredSessionEntry {
  const toolCalls = Array.isArray(idOrToolCalls)
    ? idOrToolCalls
    : [{id: idOrToolCalls, name: name ?? "unknown"}];

  return {
    type: "message",
    message: {
      role: "assistant",
      content: toolCalls.map((toolCall) => ({
        type: "toolCall",
        id: toolCall.id,
        name: toolCall.name,
      })),
      stopReason: "toolUse",
    },
  };
}

function customEntry(customType: string, data: unknown): MonitoredSessionEntry {
  return {type: "custom", customType, data};
}

function messageEntry(params: {
  id: string;
  parentId: string | null;
  message: unknown;
}) {
  return {
    type: "message",
    id: params.id,
    parentId: params.parentId,
    message: params.message,
  };
}

function jsonLine(value: unknown) {
  return JSON.stringify(value);
}
