import {describe, expect, test} from "vitest";
import {
  CONTROL_PROTOCOL_VERSION,
  type ControlEndEvent,
  type ControlReply,
  type ControlRequest,
  decodeControlEndEventLine,
  decodeControlReplyLine,
  decodeControlRequestLine,
  encodeControlMessage,
  readControlLines,
} from "./protocol.js";

describe("control protocol", () => {
  test("round trips v1 request, reply, and event objects as NDJSON", () => {
    const messages: Array<ControlRequest | ControlReply | ControlEndEvent> = [
      {
        v: CONTROL_PROTOCOL_VERSION,
        type: "request",
        id: "1",
        command: "status",
      },
      {
        v: CONTROL_PROTOCOL_VERSION,
        type: "reply",
        id: "1",
        ok: true,
        data: {
          idle: true,
          agentId: "scout",
          turns: 0,
          toolCalls: 0,
          activity: [],
        },
      },
      {
        v: CONTROL_PROTOCOL_VERSION,
        type: "reply",
        id: "2",
        ok: true,
      },
      {
        v: CONTROL_PROTOCOL_VERSION,
        type: "event",
        event: "end",
        result: "failed",
        reason: "agent_aborted",
        stopReason: "aborted",
      },
    ];

    for (const message of messages) {
      const encoded = encodeControlMessage(message);

      expect(encoded.endsWith("\n")).toBe(true);
      expect(JSON.parse(encoded)).toEqual(message);
    }
  });

  test("parses multiple lines in one chunk", () => {
    const status = encodeControlMessage({
      v: CONTROL_PROTOCOL_VERSION,
      type: "request",
      id: "1",
      command: "status",
    });
    const abort = encodeControlMessage({
      v: CONTROL_PROTOCOL_VERSION,
      type: "request",
      id: "2",
      command: "abort",
    });

    expect(readControlLines({buffer: "", chunk: `${status}${abort}`})).toEqual({
      lines: [status.trimEnd(), abort.trimEnd()],
      buffer: "",
    });
  });

  test("keeps partial lines in the carry buffer", () => {
    const first = readControlLines({
      buffer: "",
      chunk: '{"v":1,"type":"request"',
    });

    expect(first).toEqual({
      lines: [],
      buffer: '{"v":1,"type":"request"',
    });

    const second = readControlLines({
      buffer: first.buffer,
      chunk: ',"id":"1","command":"status"}\n',
    });

    expect(second).toEqual({
      lines: ['{"v":1,"type":"request","id":"1","command":"status"}'],
      buffer: "",
    });
  });

  test("accepts status and abort requests", () => {
    expect(
      decodeControlRequestLine(
        JSON.stringify({
          v: CONTROL_PROTOCOL_VERSION,
          type: "request",
          id: "status-1",
          command: "status",
        }),
      ),
    ).toEqual({
      ok: true,
      value: {
        v: CONTROL_PROTOCOL_VERSION,
        type: "request",
        id: "status-1",
        command: "status",
      },
    });

    expect(
      decodeControlRequestLine(
        JSON.stringify({
          v: CONTROL_PROTOCOL_VERSION,
          type: "request",
          id: "abort-1",
          command: "abort",
        }),
      ),
    ).toEqual({
      ok: true,
      value: {
        v: CONTROL_PROTOCOL_VERSION,
        type: "request",
        id: "abort-1",
        command: "abort",
      },
    });
  });

  test("accepts status, abort, and error replies", () => {
    expect(
      decodeControlReplyLine(
        JSON.stringify({
          v: CONTROL_PROTOCOL_VERSION,
          type: "reply",
          id: "status-1",
          ok: true,
          data: {
            idle: true,
            agentId: "scout",
            turns: 0,
            toolCalls: 0,
            activity: [],
            endEvent: {
              v: CONTROL_PROTOCOL_VERSION,
              type: "event",
              event: "end",
              result: "completed",
              reason: "agent_completed",
              resultText: "done",
            },
          },
        }),
      ),
    ).toEqual({
      ok: true,
      value: {
        v: CONTROL_PROTOCOL_VERSION,
        type: "reply",
        id: "status-1",
        ok: true,
        data: {
          idle: true,
          agentId: "scout",
          turns: 0,
          toolCalls: 0,
          activity: [],
          endEvent: {
            v: CONTROL_PROTOCOL_VERSION,
            type: "event",
            event: "end",
            result: "completed",
            reason: "agent_completed",
            resultText: "done",
          },
        },
      },
    });

    expect(
      decodeControlReplyLine(
        JSON.stringify({
          v: CONTROL_PROTOCOL_VERSION,
          type: "reply",
          id: "abort-1",
          ok: true,
        }),
      ),
    ).toEqual({
      ok: true,
      value: {
        v: CONTROL_PROTOCOL_VERSION,
        type: "reply",
        id: "abort-1",
        ok: true,
      },
    });

    expect(
      decodeControlReplyLine(
        JSON.stringify({
          v: CONTROL_PROTOCOL_VERSION,
          type: "reply",
          id: "bad-1",
          ok: false,
          error: "abort unavailable",
        }),
      ),
    ).toEqual({
      ok: true,
      value: {
        v: CONTROL_PROTOCOL_VERSION,
        type: "reply",
        id: "bad-1",
        ok: false,
        error: "abort unavailable",
      },
    });
  });

  test("rejects invalid replies without throwing", () => {
    expectDecodeFailure("not json", decodeControlReplyLine);
    expectDecodeFailure(
      JSON.stringify({
        v: CONTROL_PROTOCOL_VERSION,
        type: "reply",
        id: "status-1",
        ok: true,
        data: {idle: "yes", agentId: "scout"},
      }),
      decodeControlReplyLine,
      {id: "status-1"},
    );
    expectDecodeFailure(
      JSON.stringify({
        v: CONTROL_PROTOCOL_VERSION,
        type: "reply",
        id: "abort-1",
        ok: false,
      }),
      decodeControlReplyLine,
      {id: "abort-1"},
    );
  });

  test("accepts terminal end event variants", () => {
    const events: ControlEndEvent[] = [
      {
        v: CONTROL_PROTOCOL_VERSION,
        type: "event",
        event: "end",
        result: "completed",
        reason: "agent_completed",
        stopReason: null,
      },
      {
        v: CONTROL_PROTOCOL_VERSION,
        type: "event",
        event: "end",
        result: "failed",
        reason: "agent_failed",
        errorMessage: "model error",
      },
      {
        v: CONTROL_PROTOCOL_VERSION,
        type: "event",
        event: "end",
        result: "failed",
        reason: "agent_aborted",
        stopReason: "aborted",
      },
      {
        v: CONTROL_PROTOCOL_VERSION,
        type: "event",
        event: "end",
        result: "failed",
        reason: "activation_failed",
        message: "missing agent",
      },
      {
        v: CONTROL_PROTOCOL_VERSION,
        type: "event",
        event: "end",
        result: "failed",
        reason: "render_failed",
        errorMessage: "template exploded",
      },
    ];

    for (const event of events) {
      expect(decodeControlEndEventLine(JSON.stringify(event))).toEqual({
        ok: true,
        value: event,
      });
    }
  });

  test("rejects invalid terminal end events without throwing", () => {
    expectDecodeFailure("not json", decodeControlEndEventLine);
    expectDecodeFailure(
      JSON.stringify({
        v: CONTROL_PROTOCOL_VERSION,
        type: "event",
        event: "end",
        result: "completed",
        reason: "agent_failed",
      }),
      decodeControlEndEventLine,
    );
    expectDecodeFailure(
      JSON.stringify({
        v: CONTROL_PROTOCOL_VERSION,
        type: "event",
        event: "end",
        result: "failed",
        reason: "activation_failed",
      }),
      decodeControlEndEventLine,
    );
  });

  test("rejects unsupported versions with a request id when available", () => {
    expectDecodeFailure(
      JSON.stringify({v: 2, type: "request", id: "1", command: "status"}),
      decodeControlRequestLine,
      {id: "1"},
    );
  });

  test("decodes an error reply from any protocol version", () => {
    const reply = {v: 2, id: "1", type: "reply", ok: false, error: "No."};

    expect(decodeControlReplyLine(JSON.stringify(reply))).toEqual({
      ok: true,
      value: reply,
    });
  });

  test("rejects unknown commands with a request id", () => {
    expectDecodeFailure(
      JSON.stringify({
        v: CONTROL_PROTOCOL_VERSION,
        type: "request",
        id: "1",
        command: "pause",
      }),
      decodeControlRequestLine,
      {id: "1"},
    );
  });

  test("rejects invalid payloads without throwing", () => {
    expectDecodeFailure("not json", decodeControlRequestLine);
    expectDecodeFailure("[]", decodeControlRequestLine);
    expectDecodeFailure(
      JSON.stringify({
        v: CONTROL_PROTOCOL_VERSION,
        type: "event",
        id: "1",
        event: "end",
      }),
      decodeControlRequestLine,
      {id: "1"},
    );
    expectDecodeFailure(
      JSON.stringify({
        v: CONTROL_PROTOCOL_VERSION,
        type: "request",
        id: "",
        command: "status",
      }),
      decodeControlRequestLine,
    );
    expectDecodeFailure(
      JSON.stringify({
        v: CONTROL_PROTOCOL_VERSION,
        type: "request",
        id: "1",
        command: "status",
        data: {},
      }),
      decodeControlRequestLine,
      {id: "1"},
    );
  });
});

function expectDecodeFailure(
  line: string,
  decode: (
    line: string,
  ) => {ok: true; value: unknown} | {ok: false; error: string},
  expected?: {id: string},
) {
  const result = decode(line);

  expect(result).toMatchObject({
    ok: false,
    ...expected,
    error: expect.any(String),
  });
}
