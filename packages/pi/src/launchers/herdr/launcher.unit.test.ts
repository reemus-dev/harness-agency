import {execFile} from "node:child_process";
import {createConnection} from "node:net";
import {afterEach, describe, expect, test, vi} from "vitest";
import type {
  SubagentSpawnCommand,
  SubagentSpawnDetails,
} from "../../subagent-tool/spawn.js";
import {createHerdrSubagentLauncher} from "./launcher.js";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: vi.fn(),
}));
vi.mock("node:net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:net")>()),
  createConnection: vi.fn(),
}));

const SESSION_PATH = "/tmp/agency/run/session.jsonl";

type Request = {
  method: string;
  params: Record<string, unknown>;
};

class FakeSocket {
  readonly destroy = vi.fn();
  readonly handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  readonly setEncoding = vi.fn();
  readonly setTimeout = vi.fn();
  readonly write = vi.fn((payload: string) => {
    this.onRequest(JSON.parse(payload) as Request);
    return true;
  });

  constructor(readonly onRequest: (request: Request) => void) {}

  on(event: string, handler: (...args: unknown[]) => void) {
    const handlers = this.handlers.get(event) ?? [];
    handlers.push(handler);
    this.handlers.set(event, handlers);
    return this;
  }

  emit(event: string, ...args: unknown[]) {
    for (const handler of this.handlers.get(event) ?? []) {
      handler(...args);
    }
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("createHerdrSubagentLauncher", () => {
  test("rejects an unsupported account shell before creating Herdr state", async () => {
    const launcher = createHerdrSubagentLauncher({
      loginShellPath: "/bin/tcsh",
    });

    await expect(
      launcher.start({
        name: "unsupported-shell",
        command: command(),
        details: details(),
      }),
    ).rejects.toThrow("Unsupported account login shell");
    expect(execFile).not.toHaveBeenCalled();
  });

  test("acknowledges the subscription before launch and retains an early target exit", async () => {
    const requests: Request[] = [];
    const {sockets, tabClose} = setupHerdr((socket, request) => {
      requests.push(request);
      if (request.method === "events.subscribe") {
        const acknowledgement = `${JSON.stringify({
          result: {type: "subscription_started"},
        })}\n`;
        socket.emit("data", acknowledgement.slice(0, 9));
        socket.emit("data", acknowledgement.slice(9));
        return;
      }

      expect(request.method).toBe("layout.apply");
      sockets[0]?.emit(
        "data",
        `${paneExited("old-pane")}
${paneExited("pane-id")}\n`,
      );
      socket.emit("data", `${layoutResult("tab-id", "pane-id")}\n`);
    });

    const launcher = createHerdrSubagentLauncher({
      loginShellPath: "/test/bash",
    });
    const handle = await launcher.start({
      name: "launch-test",
      command: command(),
      details: details(),
    });

    expect(requests.map(({method}) => method)).toEqual([
      "events.subscribe",
      "layout.apply",
    ]);
    expect(requests[0]).toEqual({
      id: "agency:events:subscribe",
      method: "events.subscribe",
      params: {subscriptions: [{type: "pane.exited"}]},
    });
    expect(requests[1]).toEqual({
      id: "agency:layout:apply",
      method: "layout.apply",
      params: {
        workspace_id: "workspace-id",
        tab_label: "project-launch-test-0123456789abcdef-1",
        focus: false,
        root: {
          type: "pane",
          cwd: "/tmp/project",
          command: [
            "sh",
            "-c",
            'exec "$@" 2> /tmp/agency/run.log',
            "sh",
            "/test/bash",
            "-lc",
            'exec "$@"',
            "/test/bash",
            "pi",
            "--session",
            SESSION_PATH,
          ],
        },
      },
    });

    await expect(
      handle.waitForExit(new AbortController().signal),
    ).resolves.toBe(undefined);
    await handle.stop();
    await handle.stop();
    expect(sockets[0]?.destroy).toHaveBeenCalledOnce();
    expect(tabClose).toHaveBeenCalledOnce();
  });

  test("ignores historical and concurrent exits for another workspace or pane", async () => {
    const {sockets} = setupHerdr((socket, request) => {
      if (request.method === "events.subscribe") {
        socket.emit(
          "data",
          `${JSON.stringify({result: {type: "subscription_started"}})}\n${paneExited("pane-id", "other-workspace")}\n${paneExited("other-pane")}\n`,
        );
        return;
      }
      socket.emit("data", `${layoutResult("tab-id", "pane-id")}\n`);
    });
    const handle = await createHerdrSubagentLauncher({
      loginShellPath: "/bin/sh",
    }).start({name: "ignored", command: command(), details: details()});
    const controller = new AbortController();
    let settled = false;
    const exited = handle.waitForExit(controller.signal).then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);
    sockets[0]?.emit("data", `${paneExited("pane-id")}\n`);
    await exited;
    expect(settled).toBe(true);
    await handle.stop();
  });

  test("routes crossed concurrent exits only to their matching launch", async () => {
    const subscriptions: FakeSocket[] = [];
    const {sockets} = setupHerdr((socket, request) => {
      if (request.method === "events.subscribe") {
        subscriptions.push(socket);
        socket.emit(
          "data",
          `${JSON.stringify({result: {type: "subscription_started"}})}\n`,
        );
        return;
      }

      const label = request.params.tab_label;
      const paneId =
        typeof label === "string" && label.includes("launch-a")
          ? "pane-a"
          : "pane-b";
      socket.emit("data", `${layoutResult(`tab-${paneId}`, paneId)}\n`);
    });
    const launcher = createHerdrSubagentLauncher({loginShellPath: "/bin/sh"});
    const [handleA, handleB] = await Promise.all([
      launcher.start({
        name: "launch-a",
        command: command(),
        details: details(),
      }),
      launcher.start({
        name: "launch-b",
        command: command(),
        details: details(),
      }),
    ]);
    let exitedA = false;
    let exitedB = false;
    const waitA = handleA
      .waitForExit(new AbortController().signal)
      .then(() => (exitedA = true));
    const waitB = handleB
      .waitForExit(new AbortController().signal)
      .then(() => (exitedB = true));

    for (const subscription of subscriptions) {
      subscription.emit("data", `${paneExited("pane-a")}\n`);
    }
    await waitA;
    expect(exitedA).toBe(true);
    expect(exitedB).toBe(false);

    for (const subscription of subscriptions) {
      subscription.emit("data", `${paneExited("pane-b")}\n`);
    }
    await waitB;
    expect(exitedB).toBe(true);
    await Promise.all([handleA.stop(), handleB.stop()]);
    expect(
      sockets.filter((socket) => socket.destroy.mock.calls.length > 0),
    ).toHaveLength(4);
  });

  test("surfaces subscription transport closure distinctly", async () => {
    const {sockets} = setupHerdr((socket, request) => {
      if (request.method === "events.subscribe") {
        socket.emit(
          "data",
          `${JSON.stringify({result: {type: "subscription_started"}})}\n`,
        );
        return;
      }
      socket.emit("data", `${layoutResult("tab-id", "pane-id")}\n`);
    });
    const handle = await createHerdrSubagentLauncher({
      loginShellPath: "/bin/sh",
    }).start({name: "closed", command: command(), details: details()});
    const exited = handle.waitForExit(new AbortController().signal);

    sockets[0]?.emit("end");

    await expect(exited).rejects.toThrow(
      "Herdr pane exit subscription closed unexpectedly",
    );
    await handle.stop();
  });

  test("reconciles a created tab when the layout response is dropped", async () => {
    const label = "project-ambiguous-0123456789abcdef-1";
    const {tabClose, tabList} = setupHerdr(
      (socket, request) => {
        if (request.method === "events.subscribe") {
          socket.emit(
            "data",
            `${JSON.stringify({result: {type: "subscription_started"}})}\n`,
          );
          return;
        }

        socket.emit("end");
      },
      {
        tabs: [
          {tab_id: "orphan-a", label},
          {tab_id: "unrelated", label: "another-launch"},
          {tab_id: "orphan-b", label},
        ],
      },
    );

    await expect(
      createHerdrSubagentLauncher({loginShellPath: "/bin/sh"}).start({
        name: "ambiguous",
        command: command(),
        details: details(),
      }),
    ).rejects.toThrow("Herdr API socket closed without a response");
    expect(tabList).toHaveBeenCalledWith("workspace-id");
    expect(tabClose).toHaveBeenCalledTimes(2);
    expect(tabClose).toHaveBeenCalledWith("orphan-a");
    expect(tabClose).toHaveBeenCalledWith("orphan-b");
    expect(tabClose).not.toHaveBeenCalledWith("unrelated");
  });

  test("surfaces malformed events and cleans up a launched tab once", async () => {
    const {sockets, tabClose} = setupHerdr((socket, request) => {
      if (request.method === "events.subscribe") {
        socket.emit(
          "data",
          `${JSON.stringify({result: {type: "subscription_started"}})}\n`,
        );
        return;
      }

      sockets[0]?.emit(
        "data",
        `${JSON.stringify({event: "pane_exited", data: {pane_id: 42}})}\n`,
      );
      socket.emit("data", `${layoutResult("tab-id", "pane-id")}\n`);
    });

    await expect(
      createHerdrSubagentLauncher({loginShellPath: "/bin/sh"}).start({
        name: "malformed",
        command: command(),
        details: details(),
      }),
    ).rejects.toThrow("Invalid Herdr pane exit event");
    expect(sockets[0]?.destroy).toHaveBeenCalledOnce();
    expect(tabClose).toHaveBeenCalledOnce();
  });
});

function setupHerdr(
  onRequest: (socket: FakeSocket, request: Request) => void,
  options: {
    tabs?: Array<{tab_id: string; label: string}>;
  } = {},
) {
  vi.stubEnv("HERDR_SOCKET_PATH", "/tmp/herdr.sock");
  const tabClose = vi.fn<(tabId: string) => void>();
  const tabList = vi.fn<(workspaceId: string) => void>();
  vi.mocked(execFile).mockImplementation((_file, argv, _options, callback) => {
    if (typeof callback !== "function") {
      throw new TypeError("Expected execFile callback");
    }

    const herdrArgv = argv as string[];
    switch (herdrArgv.slice(0, 2).join(" ")) {
      case "workspace list": {
        callback(
          null,
          JSON.stringify({
            result: {
              type: "workspace_list",
              workspaces: [{workspace_id: "workspace-id", label: "🤖 agency"}],
            },
          }),
          "",
        );
        break;
      }
      case "tab list": {
        const workspaceId = herdrArgv[3];
        if (!workspaceId) {
          throw new TypeError("Expected tab list workspace ID");
        }
        tabList(workspaceId);
        callback(
          null,
          JSON.stringify({
            result: {type: "tab_list", tabs: options.tabs ?? []},
          }),
          "",
        );
        break;
      }
      case "tab close": {
        const tabId = herdrArgv[2];
        if (!tabId) {
          throw new TypeError("Expected tab close ID");
        }
        tabClose(tabId);
        callback(null, "", "");
        break;
      }
      default: {
        throw new Error(`Unexpected Herdr command: ${herdrArgv.join(" ")}`);
      }
    }
    return undefined as never;
  });

  const sockets: FakeSocket[] = [];
  vi.mocked(createConnection).mockImplementation(() => {
    const socket = new FakeSocket((request) => onRequest(socket, request));
    sockets.push(socket);
    queueMicrotask(() => socket.emit("connect"));
    return socket as never;
  });

  return {sockets, tabClose, tabList};
}

function paneExited(paneId: string, workspaceId = "workspace-id") {
  return JSON.stringify({
    event: "pane_exited",
    data: {pane_id: paneId, workspace_id: workspaceId},
  });
}

function layoutResult(tabId: string, paneId: string) {
  return JSON.stringify({
    result: {
      type: "layout_apply",
      layout: {
        tab_id: tabId,
        root: {type: "pane", pane_id: paneId},
      },
    },
  });
}

function command(): SubagentSpawnCommand {
  return {
    command: "pi",
    argv: ["--session", SESSION_PATH],
    env: {},
    cwd: "/tmp/project",
  };
}

function details(): SubagentSpawnDetails {
  return {
    continuationId: "0123456789abcdef",
    invocation: 1,
    dir: "/tmp/agency/run",
    promptPath: "/tmp/agency/run/prompt-1.md",
    sessionPath: SESSION_PATH,
    endFilePath: "/tmp/agency/run/end-1.json",
    controlSocketPath: "/tmp/agency/run.sock",
    stderrLogPath: "/tmp/agency/run.log",
  };
}
