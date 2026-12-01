import {describe, expect, test} from "vitest";
import {parseSessionLines, parseSessionText} from "./parser.js";

describe("session monitor parser", () => {
  test("parses message, custom, and unknown entries", () => {
    const parsed = parseSessionLines([
      jsonLine({type: "message", message: {role: "user", content: "hello"}}),
      jsonLine({
        type: "custom",
        customType: "agency:active-agent",
        data: {v: 1, agentId: "scout"},
      }),
      jsonLine({type: "compaction", summary: "old context"}),
    ]);

    expect(parsed.lineErrors).toEqual([]);
    expect(parsed.entries).toEqual([
      {type: "message", message: {role: "user"}},
      {
        type: "custom",
        customType: "agency:active-agent",
        data: {v: 1, agentId: "scout"},
      },
      {type: "unknown", rawType: "compaction"},
    ]);
  });

  test("parses assistant text and tool calls structurally", () => {
    const parsed = parseSessionText(
      `${jsonLine({
        type: "message",
        message: {
          role: "assistant",
          content: [
            {type: "text", text: "I'll read it"},
            {
              type: "toolCall",
              id: "tool-1",
              name: "read",
              arguments: {path: "README.md"},
            },
            {type: "thinking", text: "private"},
          ],
          stopReason: "toolUse",
        },
      })}\n`,
    );

    expect(parsed).toEqual({
      entries: [
        {
          type: "message",
          message: {
            role: "assistant",
            content: [
              {type: "text", text: "I'll read it"},
              {type: "toolCall", id: "tool-1", name: "read"},
              {type: "unknown", rawType: "thinking"},
            ],
            stopReason: "toolUse",
            errorMessage: undefined,
          },
        },
      ],
      lineErrors: [],
    });
  });

  test("parses tool result messages", () => {
    const parsed = parseSessionLines([
      jsonLine({
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "tool-1",
          toolName: "read",
          isError: false,
        },
      }),
    ]);

    expect(parsed.entries).toEqual([
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "tool-1",
          toolName: "read",
          isError: false,
        },
      },
    ]);
  });

  test("reports malformed or structurally unusable lines and keeps parsing", () => {
    const parsed = parseSessionLines(
      [
        "not json",
        "[]",
        jsonLine({message: {role: "user"}}),
        jsonLine({type: "message", message: {role: "unknown"}}),
        jsonLine({type: "message", message: {role: "user"}}),
      ],
      {startLineNumber: 10},
    );

    expect(parsed.entries).toEqual([
      {type: "message", message: {role: "user"}},
    ]);
    expect(parsed.lineErrors).toEqual([
      {lineNumber: 10, message: "Malformed JSON", line: "not json"},
      {lineNumber: 11, message: "Session entry must be an object", line: "[]"},
      {
        lineNumber: 12,
        message: "Session entry type must be a string",
        line: jsonLine({message: {role: "user"}}),
      },
      {
        lineNumber: 13,
        message: "Session message entry is not recognized",
        line: jsonLine({type: "message", message: {role: "unknown"}}),
      },
    ]);
  });
});

function jsonLine(value: unknown) {
  return JSON.stringify(value);
}
