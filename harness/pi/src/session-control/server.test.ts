import {access, mkdtemp, rm, writeFile} from "node:fs/promises";
import net from "node:net";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test, vi} from "vitest";
import {
  CONTROL_PROTOCOL_VERSION,
  type ControlEndEvent,
  type ControlRequest,
  type ControlStatus,
  encodeControlMessage,
  readControlLines,
} from "./protocol.js";
import {ControlSocketServer} from "./server.js";

const tempDirs: string[] = [];
const controlServers: ControlSocketServer[] = [];
const clients: net.Socket[] = [];
const rawServers: net.Server[] = [];

const DEFAULT_STATUS: ControlStatus = {
  idle: true,
  agentId: "scout",
  turns: 0,
  toolCalls: 0,
  activity: [],
};

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => closeClient(client)));
  await Promise.all(
    controlServers.splice(0).map((server) => server.close().catch(() => {})),
  );
  await Promise.all(
    rawServers.splice(0).map((server) => closeRawServer(server)),
  );
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("ControlSocketServer", () => {
  test("binding creates a socket file", async () => {
    const socketPath = await tempSocketPath();
    const server = await startControlServer(socketPath);
    controlServers.push(server);

    await expect(access(socketPath)).resolves.toBeUndefined();
  });

  test("status replies with the injected status snapshot", async () => {
    const socketPath = await tempSocketPath();
    const server = await startControlServer(socketPath);
    controlServers.push(server);

    const client = await connectClient(socketPath);

    await sendRequest(client, {
      v: CONTROL_PROTOCOL_VERSION,
      type: "request",
      id: "status-1",
      command: "status",
    });

    await expect(readJsonLine(client)).resolves.toEqual({
      v: CONTROL_PROTOCOL_VERSION,
      type: "reply",
      id: "status-1",
      ok: true,
      data: DEFAULT_STATUS,
    });
  });

  test("abort calls the injected handler and replies when accepted", async () => {
    const socketPath = await tempSocketPath();
    const abort = vi.fn();
    const server = await startControlServer(socketPath, undefined, abort);
    controlServers.push(server);

    const client = await connectClient(socketPath);

    await sendRequest(client, {
      v: CONTROL_PROTOCOL_VERSION,
      type: "request",
      id: "abort-1",
      command: "abort",
    });

    await expect(readJsonLine(client)).resolves.toEqual({
      v: CONTROL_PROTOCOL_VERSION,
      type: "reply",
      id: "abort-1",
      ok: true,
    });
    expect(abort).toHaveBeenCalledTimes(1);
  });

  test("handler failures return an error reply", async () => {
    const socketPath = await tempSocketPath();
    const server = await startControlServer(socketPath, undefined, () => {
      throw new TypeError("abort unavailable");
    });
    controlServers.push(server);

    const client = await connectClient(socketPath);

    await sendRequest(client, {
      v: CONTROL_PROTOCOL_VERSION,
      type: "request",
      id: "abort-1",
      command: "abort",
    });

    await expect(readJsonLine(client)).resolves.toMatchObject({
      v: CONTROL_PROTOCOL_VERSION,
      type: "reply",
      id: "abort-1",
      ok: false,
      error: expect.stringContaining("abort unavailable"),
    });
  });

  test("request validation failures reply when a request id is available", async () => {
    const socketPath = await tempSocketPath();
    const server = await startControlServer(socketPath);
    controlServers.push(server);

    const client = await connectClient(socketPath);
    client.write(
      `${JSON.stringify({
        v: CONTROL_PROTOCOL_VERSION,
        type: "request",
        id: "bad-1",
        command: "unknown",
      })}\n`,
    );

    await expect(readJsonLine(client)).resolves.toMatchObject({
      v: CONTROL_PROTOCOL_VERSION,
      type: "reply",
      id: "bad-1",
      ok: false,
      error: expect.any(String),
    });
  });

  test("malformed JSON without an id does not crash the server", async () => {
    const socketPath = await tempSocketPath();
    const server = await startControlServer(socketPath, {
      ...DEFAULT_STATUS,
      idle: false,
    });
    controlServers.push(server);

    const client = await connectClient(socketPath);
    client.write("not json\n");
    await sendRequest(client, {
      v: CONTROL_PROTOCOL_VERSION,
      type: "request",
      id: "status-1",
      command: "status",
    });

    await expect(readJsonLine(client)).resolves.toMatchObject({
      type: "reply",
      id: "status-1",
      ok: true,
    });
  });

  test("events broadcast to multiple connected clients", async () => {
    const socketPath = await tempSocketPath();
    const server = await startControlServer(socketPath);
    controlServers.push(server);
    const first = await connectClient(socketPath);
    const second = await connectClient(socketPath);

    const event: ControlEndEvent = {
      v: CONTROL_PROTOCOL_VERSION,
      type: "event",
      event: "end",
      result: "completed",
      reason: "agent_completed",
      stopReason: "stop",
    };
    server.emitEvent(event);

    await expect(readJsonLine(first)).resolves.toEqual(event);
    await expect(readJsonLine(second)).resolves.toEqual(event);
  });

  test("regular files at the socket path are rejected", async () => {
    const socketPath = await tempSocketPath();
    await writeFile(socketPath, "not a socket");

    const server = new ControlSocketServer(socketPath, {
      status: () => DEFAULT_STATUS,
      abort: () => {},
      start: async () => {},
    });

    await expect(server.start()).rejects.toThrow(/not a socket/u);
    await server.close();

    await expect(access(socketPath)).resolves.toBeUndefined();
  });

  test("stale socket paths are unlinked and rebound", async () => {
    const socketPath = await tempSocketPath();
    const staleServer = net.createServer();
    await listen(staleServer, socketPath);
    await closeRawServer(staleServer);

    const server = await startControlServer(socketPath);
    controlServers.push(server);
    const client = await connectClient(socketPath);

    await sendRequest(client, {
      v: CONTROL_PROTOCOL_VERSION,
      type: "request",
      id: "status-1",
      command: "status",
    });

    await expect(readJsonLine(client)).resolves.toMatchObject({
      type: "reply",
      id: "status-1",
      ok: true,
    });
  });

  test("live socket collisions reject", async () => {
    const socketPath = await tempSocketPath();
    const liveServer = net.createServer();
    rawServers.push(liveServer);
    await listen(liveServer, socketPath);

    const server = new ControlSocketServer(socketPath, {
      status: () => DEFAULT_STATUS,
      abort: () => {},
      start: async () => {},
    });

    await expect(server.start()).rejects.toThrow(/already exists and is live/u);
    await server.close();

    const client = await connectClient(socketPath);
    client.end();
  });

  test("close unlinks the socket and is idempotent", async () => {
    const socketPath = await tempSocketPath();
    const server = await startControlServer(socketPath);

    await server.close();
    await server.close();

    await expect(access(socketPath)).rejects.toThrow();
  });
});

async function startControlServer(
  socketPath: string,
  status = DEFAULT_STATUS,
  abort: () => void | Promise<void> = () => {},
) {
  const server = new ControlSocketServer(socketPath, {
    status: () => status,
    abort,
    start: async () => {},
  });
  await server.start();
  return server;
}

async function tempSocketPath() {
  const dir = await mkdtemp(path.join(tmpdir(), "agency-control-"));
  tempDirs.push(dir);
  return path.join(dir, "control.sock");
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

async function listen(server: net.Server, socketPath: string) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
}

async function closeClient(client: net.Socket) {
  if (client.destroyed) return;
  client.destroy();
}

async function closeRawServer(server: net.Server) {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}
