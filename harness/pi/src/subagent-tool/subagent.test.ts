import {afterEach, describe, expect, test, vi} from "vitest";
import type {Agent} from "../config.js";
import type {SubagentLauncher} from "../launchers/launcher.js";
import {ControlSocketClient} from "../session-control/client.js";
import {createControlEndEvent} from "../session-control/protocol.js";
import type {PreparedSubagentSpawn} from "./spawn.js";
import {Subagent, toSubagentResult} from "./subagent.js";

const {prepareSubagentSpawn} = vi.hoisted(() => ({
  prepareSubagentSpawn: vi.fn(),
}));

vi.mock("./spawn.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./spawn.js")>()),
  prepareSubagentSpawn,
}));

const preparedSpawn: PreparedSubagentSpawn = {
  details: {
    continuationId: "0123456789abcdef",
    invocation: 1,
    dir: "/tmp/agency/run",
    promptPath: "/tmp/agency/run/prompt-1.md",
    sessionPath: "/tmp/agency/run/session.jsonl",
    endFilePath: "/tmp/agency/run/end-1.json",
    controlSocketPath: "/tmp/agency/run.sock",
    stderrLogPath: "/tmp/agency/run.log",
  },
  command: {
    command: "pi",
    argv: [],
    env: {},
    cwd: "/tmp/project",
  },
};

const agent: Agent = {
  id: "reviewer",
  path: "/tmp/reviewer.md",
  scope: "project",
  settings: {
    mode: "subagent",
    models: [{model: "default", thinking: "default", env: {}}],
    variants: {},
    extensions: {base: "default"},
    flags: [],
    env: {},
    metadata: {},
  },
  promptTemplate: "Review the code",
};

afterEach(() => {
  vi.restoreAllMocks();
  prepareSubagentSpawn.mockReset();
});

describe("Subagent.create", () => {
  test("fails promptly when the launched pane exits and cancels socket connect", async () => {
    prepareSubagentSpawn.mockResolvedValue(preparedSpawn);
    const connectCancelled = vi.fn();
    vi.spyOn(ControlSocketClient, "connect").mockImplementation(
      (_socketPath, options) => {
        const signal = options?.signal;
        if (!signal) {
          throw new TypeError("Expected connect cancellation signal");
        }
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              connectCancelled();
              reject(signal.reason as Error);
            },
            {once: true},
          );
        });
      },
    );
    let reportExit: (() => void) | undefined;
    const waitForExit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          reportExit = resolve;
        }),
    );
    const stop = vi.fn(() => Promise.resolve());
    const creating = Subagent.create(
      createParams({
        start: () =>
          Promise.resolve({
            ref: {kind: "herdr", tabId: "tab"},
            waitForExit,
            release() {},
            stop,
          }),
      }),
    );
    await vi.waitFor(() => expect(waitForExit).toHaveBeenCalledOnce());

    reportExit?.();

    await expect(creating).rejects.toMatchObject({
      name: "SubagentStartupError",
      message: "Subagent pane exited before binding its control socket",
    });
    expect(connectCancelled).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  test("socket readiness cancels the exit subscription race without canceling the client", async () => {
    prepareSubagentSpawn.mockResolvedValue(preparedSpawn);
    const socket = {
      abort: vi.fn(),
      close: vi.fn(),
      start: vi.fn(() => Promise.resolve()),
      status: vi.fn(),
      waitForEnd: vi.fn(),
    };
    const connect = vi
      .spyOn(ControlSocketClient, "connect")
      .mockResolvedValue(socket as never);
    const cancelled = vi.fn();
    const waitForExit = vi.fn(
      (signal: AbortSignal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              cancelled();
              reject(signal.reason as Error);
            },
            {once: true},
          );
        }),
    );
    const stop = vi.fn(() => Promise.resolve());

    const child = await Subagent.create(
      createParams({
        start: () =>
          Promise.resolve({
            ref: {kind: "herdr", tabId: "tab"},
            waitForExit,
            release() {},
            stop,
          }),
      }),
    );

    expect(connect).toHaveBeenCalledWith(
      preparedSpawn.details.controlSocketPath,
      {signal: expect.any(AbortSignal), timeoutMs: 30_000},
    );
    const connectSignal = connect.mock.calls[0]?.[1]?.signal;
    expect(connectSignal?.aborted).toBe(false);
    expect(cancelled).toHaveBeenCalledOnce();
    await child.stop();
    expect(connectSignal?.aborted).toBe(false);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  test("preserves subscription failures and cancels socket connect", async () => {
    prepareSubagentSpawn.mockResolvedValue(preparedSpawn);
    const connectCancelled = vi.fn();
    vi.spyOn(ControlSocketClient, "connect").mockImplementation(
      (_socketPath, options) => {
        const signal = options?.signal;
        if (!signal) {
          throw new TypeError("Expected connect cancellation signal");
        }
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              connectCancelled();
              reject(signal.reason as Error);
            },
            {once: true},
          );
        });
      },
    );
    const stop = vi.fn(() => Promise.resolve());
    const failure = new Error("Launcher exit watch failed");

    await expect(
      Subagent.create(
        createParams({
          start: () =>
            Promise.resolve({
              ref: {kind: "herdr", tabId: "tab"},
              release() {},
              waitForExit: () => Promise.reject(failure),
              stop,
            }),
        }),
      ),
    ).rejects.toMatchObject({
      name: "SubagentStartupError",
      message: failure.message,
    });
    expect(connectCancelled).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  test("closes a client that resolves after pane exit won the race", async () => {
    prepareSubagentSpawn.mockResolvedValue(preparedSpawn);
    let resolveConnect: ((client: ControlSocketClient) => void) | undefined;
    vi.spyOn(ControlSocketClient, "connect").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConnect = resolve;
        }),
    );
    let reportExit: (() => void) | undefined;
    const waitForExit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          reportExit = resolve;
        }),
    );
    const stop = vi.fn(() => Promise.resolve());
    const creating = Subagent.create(
      createParams({
        start: () =>
          Promise.resolve({
            ref: {kind: "herdr", tabId: "tab"},
            waitForExit,
            release() {},
            stop,
          }),
      }),
    );
    await vi.waitFor(() => expect(waitForExit).toHaveBeenCalledOnce());

    reportExit?.();
    await expect(creating).rejects.toBeInstanceOf(Error);

    const lateClient = {close: vi.fn()};
    resolveConnect?.(lateClient as never);
    await vi.waitFor(() => expect(lateClient.close).toHaveBeenCalledOnce());
  });
});

describe("toSubagentResult", () => {
  test("maps agent_completed to a completed result carrying its text", () => {
    const result = toSubagentResult(
      createControlEndEvent({
        result: "completed",
        reason: "agent_completed",
        resultText: "the answer",
      }),
    );

    expect(result).toEqual({status: "completed", resultText: "the answer"});
  });

  test("maps agent_aborted to a failed result", () => {
    const result = toSubagentResult(
      createControlEndEvent({
        result: "failed",
        reason: "agent_aborted",
        errorMessage: "stopped by request",
      }),
    );

    expect(result).toEqual({
      status: "failed",
      reason: "agent_aborted",
      errorMessage: "stopped by request",
    });
  });

  test("maps agent_failed, falling back to stopReason for the message", () => {
    const result = toSubagentResult(
      createControlEndEvent({
        result: "failed",
        reason: "agent_failed",
        stopReason: "error",
      }),
    );

    expect(result).toEqual({
      status: "failed",
      reason: "agent_failed",
      errorMessage: "error",
    });
  });

  test("maps activation_failed, carrying its message", () => {
    const result = toSubagentResult(
      createControlEndEvent({
        result: "failed",
        reason: "activation_failed",
        message: "unknown agent id",
      }),
    );

    expect(result).toEqual({
      status: "failed",
      reason: "activation_failed",
      errorMessage: "unknown agent id",
    });
  });

  test("maps render_failed, carrying its errorMessage", () => {
    const result = toSubagentResult(
      createControlEndEvent({
        result: "failed",
        reason: "render_failed",
        errorMessage: "unknown template variable: foo",
      }),
    );

    expect(result).toEqual({
      status: "failed",
      reason: "render_failed",
      errorMessage: "unknown template variable: foo",
    });
  });
});

function createParams(launcher: SubagentLauncher) {
  return {
    cwd: "/tmp/project",
    agent,
    name: agent.id,
    prompt: "Review this",
    launcher,
    extensions: {argv: []},
    projectTrusted: false,
    agencyDir: "/tmp/home",
    piAgentDir: "/tmp/pi-agent",
    sessionId: "parent-session",
    group: "parent-group",
  };
}
