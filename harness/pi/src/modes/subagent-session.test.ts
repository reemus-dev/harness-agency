import {mkdtemp, readdir, readFile, rm, writeFile} from "node:fs/promises";
import net from "node:net";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, type Mock, test, vi} from "vitest";
import type {AgentMessage} from "@earendil-works/pi-agent-core";
import type {AssistantMessage, StopReason} from "@earendil-works/pi-ai";
import type {ExtensionContext} from "@earendil-works/pi-coding-agent";
import {AGENCY_VERSION} from "../constants.js";
import {
  CONTROL_PROTOCOL_VERSION,
  type ControlRequest,
  encodeControlMessage,
  readControlLines,
} from "../session-control/protocol.js";
import {SubagentSession} from "./subagent-session.js";

const tempDirs: string[] = [];
const clients: net.Socket[] = [];
const sessions: SubagentSession[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.destroy();
  }
  await Promise.all(sessions.splice(0).map((session) => session.stop()));
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("SubagentSession", () => {
  test("status starts idle and tracks agent lifecycle", () => {
    const session = createSession();

    expect(session.status()).toEqual({
      idle: true,
      agentId: "scout",
      turns: 0,
      toolCalls: 0,
      activity: [],
    });

    session.onAgentStart();
    expect(session.status()).toEqual({
      idle: false,
      agentId: "scout",
      turns: 0,
      toolCalls: 0,
      activity: [],
    });

    session.onAgentEnd([assistantMessage({stopReason: "length"})]);
    expect(session.status()).toEqual({
      idle: false,
      agentId: "scout",
      turns: 0,
      toolCalls: 0,
      activity: [],
    });

    session.onAgentSettled();
    expect(session.status()).toEqual({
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
        stopReason: "length",
        resultText: "",
        usage: [],
      },
    });
  });

  test("socket status replies use tracked idle state", async () => {
    const {session, client} = await startSession();

    await sendRequest(client, statusRequest("status-1"));
    await expect(readJsonLine(client)).resolves.toMatchObject({
      id: "status-1",
      ok: true,
      data: {idle: true, agentId: "scout"},
    });

    session.onAgentStart();
    await sendRequest(client, statusRequest("status-2"));
    await expect(readJsonLine(client)).resolves.toMatchObject({
      id: "status-2",
      ok: true,
      data: {idle: false, agentId: "scout"},
    });
  });

  test("socket abort while running latches until agent settles", async () => {
    const ctx = fakeContext();
    const {session, client} = await startSession({ctx});
    session.onAgentStart();

    await sendRequest(client, abortRequest("abort-1"));
    await expect(readJsonLine(client)).resolves.toMatchObject({
      id: "abort-1",
      ok: true,
    });
    expect(ctx.abort).toHaveBeenCalledTimes(1);

    expect(session.onTurnStart(ctx)).toBe(false);
    expect(ctx.abort).toHaveBeenCalledTimes(2);

    settleAgent(session, [
      assistantMessage({
        stopReason: "error",
        errorMessage: "Tool execution aborted",
      }),
    ]);
    await expect(readJsonLine(client)).resolves.toMatchObject({
      result: "failed",
      reason: "agent_aborted",
      stopReason: "error",
      errorMessage: "Tool execution aborted",
    });

    expect(session.onTurnStart(ctx)).toBe(false);
    expect(ctx.abort).toHaveBeenCalledTimes(2);
  });

  test("socket abort while idle does not latch into the next turn", async () => {
    const ctx = fakeContext();
    const {session, client} = await startSession({ctx});

    await sendRequest(client, abortRequest("abort-1"));
    await expect(readJsonLine(client)).resolves.toMatchObject({
      id: "abort-1",
      ok: true,
    });
    expect(ctx.abort).toHaveBeenCalledTimes(1);

    expect(session.onTurnStart(ctx)).toBe(false);
    expect(ctx.abort).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["error", "failed", "agent_failed"],
    ["aborted", "failed", "agent_aborted"],
    ["length", "completed", "agent_completed"],
    [undefined, "completed", "agent_completed"],
  ] as const)(
    "emits terminal events for %j stop reasons",
    async (stopReason, result, reason) => {
      const {session, client} = await startSession();

      settleAgent(session, [assistantMessage({stopReason})]);

      await expect(readJsonLine(client)).resolves.toMatchObject({
        v: CONTROL_PROTOCOL_VERSION,
        type: "event",
        event: "end",
        result,
        reason,
        stopReason: stopReason ?? null,
      });
    },
  );

  test("does not terminate on an intermediate run error", async () => {
    const {session, client} = await startSession();
    session.onAgentStart();

    session.onAgentEnd([
      assistantMessage({
        stopReason: "error",
        errorMessage: "retryable failure",
      }),
    ]);

    expect(session.status()).toMatchObject({idle: false});
    await expect(noJsonLine(client)).resolves.toBe(true);

    session.onAgentEnd([
      assistantMessage({stopReason: "length", text: "recovered"}),
    ]);
    session.onAgentSettled();

    await expect(readJsonLine(client)).resolves.toMatchObject({
      type: "event",
      event: "end",
      result: "completed",
      reason: "agent_completed",
      resultText: "recovered",
    });
  });

  test("status retains the terminal event after broadcast", async () => {
    const {session, client} = await startSession();

    settleAgent(session, [
      assistantMessage({stopReason: "length", text: "done"}),
    ]);
    await expect(readJsonLine(client)).resolves.toMatchObject({
      type: "event",
      event: "end",
      result: "completed",
      reason: "agent_completed",
      resultText: "done",
    });

    await sendRequest(client, statusRequest("status-1"));
    await expect(readJsonLine(client)).resolves.toMatchObject({
      id: "status-1",
      ok: true,
      data: {
        idle: true,
        agentId: "scout",
        endEvent: {
          type: "event",
          event: "end",
          result: "completed",
          reason: "agent_completed",
          resultText: "done",
        },
      },
    });
  });

  test("persists the final status to the end file", async () => {
    const dir = await tempDir();
    const endFilePath = path.join(dir, "end-1.json");
    const {session, client} = await startSession({endFilePath});

    settleAgent(session, [
      assistantMessage({stopReason: "stop", text: "done"}),
    ]);
    const endEvent = await readJsonLine(client);

    const persisted: unknown = JSON.parse(await readFile(endFilePath, "utf8"));
    expect(persisted).toEqual({...session.status(), endEvent});
    await expect(readdir(dir)).resolves.toEqual(["end-1.json"]);
  });

  test("still emits the end event when the end file cannot be written", async () => {
    const endFilePath = path.join(await tempDir(), "missing", "end-1.json");
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    const {session, client} = await startSession({endFilePath});

    settleAgent(session, [
      assistantMessage({stopReason: "stop", text: "done"}),
    ]);

    await expect(readJsonLine(client)).resolves.toMatchObject({
      event: "end",
      result: "completed",
      resultText: "done",
    });
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining("end file write failed"),
    );
    logError.mockRestore();
  });

  test("render failure overrides assistant stop reason once", async () => {
    const {session, client} = await startSession();

    session.onRenderFailure("Unknown variable: project");
    settleAgent(session, [assistantMessage({stopReason: "error"})]);

    await expect(readJsonLine(client)).resolves.toMatchObject({
      result: "failed",
      reason: "render_failed",
      errorMessage: "Unknown variable: project",
    });
  });

  test("render failure is not overwritten by a later socket abort", async () => {
    const ctx = fakeContext();
    const {session, client} = await startSession({ctx});
    session.onAgentStart();
    session.onRenderFailure("Unknown variable: project");

    await sendRequest(client, abortRequest("abort-1"));
    await expect(readJsonLine(client)).resolves.toMatchObject({
      id: "abort-1",
      ok: true,
    });

    settleAgent(session, [assistantMessage({stopReason: "aborted"})]);

    await expect(readJsonLine(client)).resolves.toMatchObject({
      result: "failed",
      reason: "render_failed",
      errorMessage: "Unknown variable: project",
    });
  });

  test("activation failure emits one terminal event", async () => {
    const {session, client} = await startSession();

    session.emitActivationFailed("missing agent");

    await expect(readJsonLine(client)).resolves.toMatchObject({
      type: "event",
      event: "end",
      result: "failed",
      reason: "activation_failed",
      message: "missing agent",
    });
  });

  test("activation failure followed by startup abort emits no second terminal event", async () => {
    const ctx = fakeContext();
    const {session, client} = await startSession({ctx});

    session.emitActivationFailed("missing agent");
    await expect(readJsonLine(client)).resolves.toMatchObject({
      reason: "activation_failed",
    });

    session.failStartup(ctx, "missing agent");
    expect(session.onTurnStart(ctx)).toBe(true);
    settleAgent(session, [assistantMessage({stopReason: "aborted"})]);

    await expect(noJsonLine(client)).resolves.toBe(true);
    expect(ctx.abort).toHaveBeenCalledTimes(1);
    expect(ctx.shutdown).toHaveBeenCalledTimes(1);
  });

  test("invalid startup keeps a sticky turn-start abort", () => {
    const ctx = fakeContext();
    const session = new SubagentSession({type: "invalid"});

    session.failStartup(ctx, "bad flag");

    expect(ctx.shutdown).toHaveBeenCalledTimes(1);
    expect(session.onTurnStart(ctx)).toBe(true);
    expect(ctx.abort).toHaveBeenCalledTimes(1);
  });

  test("start rejects a parent of another Agency version, whatever else it sends", async () => {
    const sendPrompt = vi.fn();
    const {session, client} = await startSession({sendPrompt});
    session.markReady();

    const request = await startRequest("start-1", "0.0.0-other");
    client.write(
      `${JSON.stringify({...request, v: 2, data: {...request.data, prompt: TASK}})}\n`,
    );

    await expect(readJsonLine(client)).resolves.toMatchObject({
      id: "start-1",
      ok: false,
      error: expect.stringContaining("0.0.0-other"),
    });
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  test("start submits the task once Pi is ready, and replies once it begins", async () => {
    const sendPrompt = vi.fn();
    const {session, client} = await startSession({sendPrompt});
    let replied = false;
    const reply = readJsonLine(client).finally(() => {
      replied = true;
    });

    await sendRequest(client, await startRequest("start-1"));
    await expect(noReplyWithin(reply)).resolves.toBe(true);
    expect(sendPrompt).not.toHaveBeenCalled();

    // A run that starts before the task is submitted is not the task's.
    session.onRunStarting();
    session.markReady();
    await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledWith(TASK));
    expect(replied).toBe(false);

    session.onRunStarting();
    await expect(reply).resolves.toMatchObject({id: "start-1", ok: true});
  });

  test("end event sums the task's reply usage per provider and model", async () => {
    const sendPrompt = vi.fn();
    const {session, client} = await startSession({sendPrompt});

    // A reply before the task arrives is not the task's.
    session.onMessageEnd(usageReply({model: "m", tokens: 100}));

    await sendRequest(client, await startRequest("start-1"));
    session.markReady();
    await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalled());
    session.onRunStarting();
    await expect(readJsonLine(client)).resolves.toMatchObject({ok: true});

    const failed = usageReply({model: "m", tokens: 1, stopReason: "error"});
    const retried = usageReply({model: "m", tokens: 2});
    const routed = usageReply({model: "m", responseModel: "m-1", tokens: 4});
    for (const message of [failed, retried, routed]) {
      session.onMessageEnd(message);
    }
    settleAgent(session, [routed]);

    await expect(readJsonLine(client)).resolves.toMatchObject({
      reason: "agent_completed",
      usage: [
        {provider: "p", model: "m", usage: usageTotals(3)},
        {provider: "p", model: "m-1", usage: usageTotals(4)},
      ],
    });
  });

  test("start fails with the reason when Agency cannot start", async () => {
    const sendPrompt = vi.fn();
    const ctx = fakeContext();
    const {session, client} = await startSession({ctx, sendPrompt});

    await sendRequest(client, await startRequest("start-1"));
    session.failStartup(ctx, "Cannot activate subagent scout");

    await expect(readJsonLine(client)).resolves.toMatchObject({
      id: "start-1",
      ok: false,
      error: expect.stringContaining("Cannot activate subagent scout"),
    });
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  test("abort before Pi is ready cancels the pending task", async () => {
    const sendPrompt = vi.fn();
    const {session, client, socketPath} = await startSession({sendPrompt});
    const abortClient = await connectClient(socketPath);

    await sendRequest(client, await startRequest("start-1"));
    await sendRequest(abortClient, abortRequest("abort-1"));
    await expect(readJsonLine(abortClient)).resolves.toMatchObject({
      ok: true,
    });
    await expect(readJsonLine(client)).resolves.toMatchObject({
      id: "start-1",
      ok: false,
    });

    session.markReady();
    await expect(noJsonLine(client)).resolves.toBe(true);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  test("stop closes socket without emitting a terminal event", async () => {
    const {session, client} = await startSession();

    await session.stop();

    await expect(noJsonLine(client)).resolves.toBe(true);
  });
});

function settleAgent(
  session: SubagentSession,
  messages: readonly AgentMessage[],
) {
  session.onAgentEnd(messages);
  session.onAgentSettled();
}

function createSession(
  controlSocketPath?: string,
  endFilePath?: string,
  sendPrompt: (prompt: string) => void = () => {},
) {
  return new SubagentSession({
    type: "active",
    agentId: "scout",
    controlSocketPath,
    endFilePath,
    sendPrompt,
  });
}

async function startSession(
  options: {
    ctx?: ReturnType<typeof fakeContext>;
    endFilePath?: string;
    sendPrompt?: (prompt: string) => void;
  } = {},
) {
  const {ctx = fakeContext(), endFilePath, sendPrompt} = options;
  const socketPath = await tempSocketPath();
  const session = createSession(socketPath, endFilePath, sendPrompt);
  sessions.push(session);
  await session.start(ctx);
  const client = await connectClient(socketPath);
  return {session, client, ctx, socketPath};
}

function fakeContext() {
  return {
    abort: vi.fn(),
    shutdown: vi.fn(),
    ui: {notify: vi.fn()},
  } as unknown as Omit<ExtensionContext, "abort" | "shutdown"> & {
    abort: Mock<() => void>;
    shutdown: Mock<() => void>;
  };
}

function assistantMessage(params: {
  stopReason?: string | null;
  errorMessage?: string;
  text?: string;
}): AgentMessage {
  return {
    role: "assistant",
    content: params.text ? [{type: "text", text: params.text}] : [],
    stopReason: params.stopReason,
    errorMessage: params.errorMessage,
  } as unknown as AgentMessage;
}

/** Usage whose every token and cost field holds `tokens`, totals included. */
function usageTotals(tokens: number) {
  const cost = {
    input: tokens,
    output: tokens,
    cacheRead: tokens,
    cacheWrite: tokens,
    total: 4 * tokens,
  };
  return {
    input: tokens,
    output: tokens,
    cacheRead: tokens,
    cacheWrite: tokens,
    totalTokens: 4 * tokens,
    cost,
  };
}

/** A reply with usage of `usageTotals(tokens)`. */
function usageReply(params: {
  model: string;
  responseModel?: string;
  tokens: number;
  stopReason?: StopReason;
}): AssistantMessage {
  const {model, responseModel, tokens, stopReason = "stop"} = params;
  return {
    role: "assistant",
    content: [],
    api: "anthropic-messages",
    provider: "p",
    model,
    responseModel,
    usage: usageTotals(tokens),
    stopReason,
    timestamp: 0,
  };
}

function statusRequest(id: string): ControlRequest {
  return {v: CONTROL_PROTOCOL_VERSION, type: "request", id, command: "status"};
}

function abortRequest(id: string): ControlRequest {
  return {v: CONTROL_PROTOCOL_VERSION, type: "request", id, command: "abort"};
}

const TASK = "Survey the repository.";

async function startRequest(
  id: string,
  agencyVersion = AGENCY_VERSION,
): Promise<ControlRequest> {
  const promptPath = path.join(await tempDir(), "prompt.md");
  await writeFile(promptPath, TASK, "utf8");
  return {
    v: CONTROL_PROTOCOL_VERSION,
    type: "request",
    id,
    command: "start",
    data: {agencyVersion, promptPath},
  };
}

async function tempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "agency-subagent-session-"));
  tempDirs.push(dir);
  return dir;
}

async function tempSocketPath() {
  return path.join(await tempDir(), "control.sock");
}

async function connectClient(socketPath: string) {
  const client = net.createConnection(socketPath);
  client.setEncoding("utf8");
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });
  return client;
}

async function sendRequest(client: net.Socket, request: ControlRequest) {
  await new Promise<void>((resolve, reject) => {
    client.write(encodeControlMessage(request), (cause) => {
      if (cause) {
        reject(cause);
        return;
      }
      resolve();
    });
  });
}

async function readJsonLine(client: net.Socket) {
  let buffer = "";

  while (true) {
    const chunk = await new Promise<string>((resolve, reject) => {
      client.once("data", resolve);
      client.once("error", reject);
    });
    const parsed = readControlLines({buffer, chunk});
    buffer = parsed.buffer;
    const [line] = parsed.lines;
    if (line) return JSON.parse(line) as unknown;
  }
}

async function noJsonLine(client: net.Socket) {
  return noReplyWithin(readJsonLine(client));
}

async function noReplyWithin(reply: Promise<unknown>) {
  const timeout = new Promise<true>((resolve) => {
    setTimeout(() => resolve(true), 20);
  });
  return Promise.race([timeout, reply.then(() => false)]);
}
