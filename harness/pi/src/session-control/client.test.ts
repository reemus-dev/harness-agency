import {mkdtemp, rm} from "node:fs/promises";
import net from "node:net";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import {ControlSocketClient} from "./client.js";
import {
  type ControlMessage,
  type ControlRequest,
  type ControlStatus,
  createControlAcceptedReply,
  createControlEndEvent,
  createControlErrorReply,
  createControlStatusReply,
  decodeControlRequestLine,
  encodeControlMessage,
  readControlLines,
} from "./protocol.js";

const tempDirs: string[] = [];
const rawServers: net.Server[] = [];
const sockets: net.Socket[] = [];

function controlStatus(overrides: Partial<ControlStatus> = {}): ControlStatus {
  return {
    idle: true,
    agentId: "scout",
    turns: 0,
    toolCalls: 0,
    activity: [],
    ...overrides,
  };
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.end();
    socket.destroy();
  }

  await Promise.all(
    rawServers.splice(0).map((server) => closeRawServer(server)),
  );
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("control client", () => {
  test("createOrConnect retries until the socket is connectable", async () => {
    const socketPath = await tempSocketPath();
    const connecting = ControlSocketClient.connect(socketPath, {
      timeoutMs: 1000,
    });

    await sleep(50);
    await startRawServer(socketPath, (socket) => {
      socket.resume();
    });

    const client = await connecting;
    client.close();
  });

  test("createOrConnect fails on timeout and abort", async () => {
    await expect(
      ControlSocketClient.connect(await tempSocketPath(), {
        timeoutMs: 50,
      }),
    ).rejects.toThrow(/Timed out waiting for control socket/u);

    const controller = new AbortController();
    const connecting = ControlSocketClient.connect(await tempSocketPath(), {
      signal: controller.signal,
      timeoutMs: 1000,
    });

    controller.abort(new Error("caller stopped waiting"));

    await expect(connecting).rejects.toThrow("caller stopped waiting");
  });

  test("status and abort reuse one connected socket", async () => {
    const socketPath = await tempSocketPath();
    let connections = 0;
    await startRawServer(socketPath, async (socket) => {
      connections += 1;

      const statusRequest = await readControlRequest(socket);
      expect(statusRequest.command).toBe("status");
      writeMessage(
        socket,
        createControlStatusReply(
          statusRequest.id,
          controlStatus({idle: false}),
        ),
      );

      const abortRequest = await readControlRequest(socket);
      expect(abortRequest.command).toBe("abort");
      writeMessage(socket, createControlAcceptedReply(abortRequest.id));
    });

    const client = await ControlSocketClient.connect(socketPath, {
      timeoutMs: 500,
    });

    await expect(client.status()).resolves.toEqual(
      controlStatus({idle: false}),
    );
    await expect(client.abort()).resolves.toBeUndefined();
    expect(connections).toBe(1);

    client.close();
  });

  test("abort rejects error replies", async () => {
    const socketPath = await tempSocketPath();
    await startRawServer(socketPath, async (socket) => {
      const request = await readControlRequest(socket);
      writeMessage(
        socket,
        createControlErrorReply(request.id, "abort refused"),
      );
    });

    const client = await ControlSocketClient.connect(socketPath, {
      timeoutMs: 500,
    });

    await expect(client.abort()).rejects.toThrow("abort refused");
    client.close();
  });

  test("status waits for the matching reply id and keeps end events", async () => {
    const socketPath = await tempSocketPath();
    const event = createControlEndEvent({
      result: "completed",
      reason: "agent_completed",
    });

    await startRawServer(socketPath, async (socket) => {
      const request = await readControlRequest(socket);
      writeMessage(
        socket,
        createControlStatusReply(
          "other-request",
          controlStatus({agentId: "wrong"}),
        ),
      );
      writeMessage(socket, event);
      await sleep(10);
      writeMessage(
        socket,
        createControlStatusReply(request.id, controlStatus()),
      );
    });

    const client = await ControlSocketClient.connect(socketPath, {
      timeoutMs: 500,
    });

    await expect(client.status()).resolves.toEqual(controlStatus());
    await expect(client.waitForEnd()).resolves.toEqual(event);

    client.close();
  });

  test("waitForEnd resolves connected waiters and caches the end event", async () => {
    const socketPath = await tempSocketPath();
    const event = createControlEndEvent({
      result: "failed",
      reason: "agent_aborted",
      stopReason: "aborted",
    });
    await startRawServer(socketPath, async (socket) => {
      const statusRequest = await readControlRequest(socket);
      expect(statusRequest.command).toBe("status");
      writeMessage(
        socket,
        createControlStatusReply(statusRequest.id, controlStatus()),
      );

      await sleep(50);
      writeMessage(socket, event);
    });

    const client = await ControlSocketClient.connect(socketPath, {
      timeoutMs: 500,
    });
    const waiting = client.waitForEnd();

    await expect(waiting).resolves.toEqual(event);
    await expect(client.waitForEnd()).resolves.toEqual(event);

    client.close();
  });

  test("waitForEnd returns the terminal event from status", async () => {
    const socketPath = await tempSocketPath();
    const event = createControlEndEvent({
      result: "completed",
      reason: "agent_completed",
      resultText: "done before connect",
    });
    await startRawServer(socketPath, async (socket) => {
      const statusRequest = await readControlRequest(socket);
      expect(statusRequest.command).toBe("status");
      writeMessage(
        socket,
        createControlStatusReply(
          statusRequest.id,
          controlStatus({idle: true, endEvent: event}),
        ),
      );
    });

    const client = await ControlSocketClient.connect(socketPath, {
      timeoutMs: 500,
    });

    await expect(client.waitForEnd()).resolves.toEqual(event);
    await expect(client.waitForEnd()).resolves.toEqual(event);

    client.close();
  });

  test("operation abort and timeout reject only that waiter", async () => {
    const socketPath = await tempSocketPath();
    await startRawServer(socketPath, async (socket) => {
      const timedOut = await readControlRequest(socket);
      expect(timedOut.command).toBe("status");
      await sleep(150);
      writeMessage(
        socket,
        createControlStatusReply(timedOut.id, controlStatus({agentId: "late"})),
      );

      const active = await readControlRequest(socket);
      writeMessage(
        socket,
        createControlStatusReply(active.id, controlStatus()),
      );
    });

    const client = await ControlSocketClient.connect(socketPath, {
      timeoutMs: 500,
    });
    await expect(client.status({timeoutMs: 50})).rejects.toThrow(
      /Timed out waiting for control reply/u,
    );
    await sleep(200);

    await expect(client.status()).resolves.toEqual(controlStatus());

    const controller = new AbortController();
    const aborted = client.waitForEnd({
      signal: controller.signal,
      timeoutMs: 1000,
    });
    controller.abort(new Error("caller aborted"));

    await expect(aborted).rejects.toThrow("caller aborted");
    client.close();
  });

  test("invalid messages fail active requests and close the client", async () => {
    const socketPath = await tempSocketPath();
    const closed = deferred<void>();
    await startRawServer(socketPath, async (socket) => {
      socket.once("close", () => {
        closed.resolve();
      });
      await readControlRequest(socket);
      socket.write("not json\n");
    });

    const client = await ControlSocketClient.connect(socketPath, {
      timeoutMs: 500,
    });

    await expect(client.status()).rejects.toThrow(
      /Invalid control socket message/u,
    );
    await expect(client.status()).rejects.toThrow(
      /Invalid control socket message/u,
    );
    await expectClosed(closed.promise, "invalid message");
  });

  test("disposal closes the socket", async () => {
    const socketPath = await tempSocketPath();
    const closed = deferred<void>();
    await startRawServer(socketPath, (socket) => {
      socket.resume();
      socket.once("close", () => {
        closed.resolve();
      });
    });

    const client = await ControlSocketClient.connect(socketPath, {
      timeoutMs: 500,
    });
    client[Symbol.dispose]();

    await expectClosed(closed.promise, "disposed client");
    await expect(client.status()).rejects.toThrow(
      "Control socket client is closed",
    );
  });
});

async function startRawServer(
  socketPath: string,
  onConnection: (socket: net.Socket) => void | Promise<void>,
) {
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    sockets.push(socket);
    void onConnection(socket);
  });

  await listen(server, socketPath);
  rawServers.push(server);
  return server;
}

function readControlRequest(socket: net.Socket): Promise<ControlRequest> {
  return new Promise((resolve, reject) => {
    let buffer = "";

    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };

    const onData = (chunk: string) => {
      const parsed = readControlLines({buffer, chunk});
      buffer = parsed.buffer;

      for (const line of parsed.lines) {
        const request = decodeControlRequestLine(line);
        cleanup();
        if (request.ok) {
          resolve(request.value);
        } else {
          reject(new TypeError(request.error));
        }
        return;
      }
    };

    const onError = (cause: Error) => {
      cleanup();
      reject(cause);
    };

    const onClose = () => {
      cleanup();
      reject(new Error("Socket closed before request arrived"));
    };

    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

function writeMessage(socket: net.Socket, message: ControlMessage) {
  socket.write(encodeControlMessage(message));
}

async function tempSocketPath() {
  const dir = await mkdtemp(path.join(tmpdir(), "agency-control-client-"));
  tempDirs.push(dir);
  return path.join(dir, "control.sock");
}

function listen(server: net.Server, socketPath: string) {
  return new Promise<void>((resolve, reject) => {
    const onError = (cause: Error) => {
      server.off("listening", onListening);
      reject(cause);
    };

    const onListening = () => {
      server.off("error", onError);
      resolve();
    };

    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(socketPath);
  });
}

function closeRawServer(server: net.Server) {
  return new Promise<void>((resolve, reject) => {
    server.close((cause) => {
      if (cause) {
        reject(cause);
        return;
      }
      resolve();
    });
  });
}

async function expectClosed(closed: Promise<void>, label: string) {
  await expect(
    Promise.race([
      closed,
      sleep(500).then(() => {
        throw new Error(`${label} socket was not closed`);
      }),
    ]),
  ).resolves.toBeUndefined();
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function deferred<T>() {
  let resolve: (value: T | PromiseLike<T>) => void;
  let reject: (cause?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {promise, resolve: resolve!, reject: reject!};
}
