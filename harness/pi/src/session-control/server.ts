import {lstat, unlink} from "node:fs/promises";
import net from "node:net";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {
  type ControlDecodeResult,
  type ControlEndEvent,
  type ControlReply,
  type ControlRequest,
  type ControlStartData,
  type ControlStatus,
  createControlAcceptedReply,
  createControlErrorReply,
  createControlStatusReply,
  decodeControlRequestLine,
  encodeControlMessage,
  readControlLines,
} from "./protocol.js";

/** Pi-facing operations injected by the subagent lifecycle layer. */
export type ControlServerHandlers = {
  status(): ControlStatus;
  abort(): void | Promise<void>;
  /**
   * Accepts the task, or rejects with the reason the child cannot run it.
   * `signal` aborts when the requesting client disconnects.
   */
  start(data: ControlStartData, signal: AbortSignal): Promise<void>;
};

/**
 * Unix-socket control plane hosted by a subagent child.
 *
 * Parent agents and other clients connect here to request status, request
 * aborts, and receive terminal lifecycle events without coupling this transport
 * layer to Pi extension APIs.
 */
export class ControlSocketServer {
  private server: net.Server | undefined;
  private readonly clients = new Set<net.Socket>();

  private started = false;
  private closing = false;
  /** Marked as true only once the server successfully binds the socket path. */
  private ownsSocket = false;

  constructor(
    private readonly socketPath: string,
    private readonly handlers: ControlServerHandlers,
  ) {}

  /** Binds the socket path and rejects live socket collisions. */
  async start() {
    if (this.closing) {
      throw new Error("Control socket server cannot restart after close");
    }

    if (this.started) return;

    await removeStaleSocket(this.socketPath);

    const server = net.createServer((socket) => {
      this.acceptClient(socket);
    });

    this.server = server;

    await new Promise<void>((resolve, reject) => {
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
      server.listen(this.socketPath);
    });

    this.started = true;
    this.ownsSocket = true;
  }

  /** Broadcasts a lifecycle event to every connected client (parent). */
  emitEvent(event: ControlEndEvent) {
    for (const client of this.clients) {
      writeSocketMessage(client, event);
    }
  }

  /** Stops accepting clients and unlinks only the owned socket path. */
  async close() {
    if (this.closing) return;
    this.closing = true;

    for (const client of this.clients) {
      client.end();
      client.destroy();
    }
    this.clients.clear();

    const server = this.server;
    this.server = undefined;
    this.started = false;

    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((cause) => {
          if (cause) {
            reject(cause);
            return;
          }
          resolve();
        });
      });
    }

    if (this.ownsSocket) {
      await unlink(this.socketPath).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code !== "ENOENT") throw cause;
      });
      this.ownsSocket = false;
    }
  }

  /** Tracks one client connection and routes complete NDJSON requests. */
  private acceptClient(socket: net.Socket) {
    let buffer = "";
    socket.setEncoding("utf8");
    this.clients.add(socket);

    socket.on("data", (chunk: string) => {
      const parsed = readControlLines({buffer, chunk});
      buffer = parsed.buffer;

      for (const line of parsed.lines) {
        if (line.trim() === "") continue;
        const request = decodeControlRequestLine(line);
        void this.handleRequest(socket, request).catch(() => {
          socket.destroy();
        });
      }
    });

    socket.on("close", () => {
      this.clients.delete(socket);
    });

    socket.on("error", () => {
      this.clients.delete(socket);
    });
  }

  /** Handle a request from a client socket and send back a reply. */
  private async handleRequest(
    socket: net.Socket,
    decoded: ControlDecodeResult<ControlRequest>,
  ) {
    if (!decoded.ok) {
      if (decoded.id) {
        const reply = createControlErrorReply(decoded.id, decoded.error);
        writeSocketMessage(socket, reply);
      }
      return;
    }

    const req = decoded.value;

    try {
      switch (req.command) {
        case "status": {
          const status = this.handlers.status();
          const reply = createControlStatusReply(req.id, status);
          writeSocketMessage(socket, reply);
          return;
        }
        case "abort": {
          await this.handlers.abort();
          writeSocketMessage(socket, createControlAcceptedReply(req.id));
          return;
        }
        case "start": {
          await this.handlers.start(req.data, closeSignal(socket));
          writeSocketMessage(socket, createControlAcceptedReply(req.id));
          return;
        }
      }

      const _exhaustive: never = req;
      throw new TypeError(
        `Unhandled control command: ${JSON.stringify(_exhaustive)}`,
      );
    } catch (cause) {
      const message = errorMessage(cause);
      const reply = createControlErrorReply(req.id, message);
      writeSocketMessage(socket, reply);
    }
  }
}

/**
 * Removes a dead unix socket left by a prior child process.
 *
 * Non-socket paths are rejected so a bad env var cannot delete arbitrary files.
 */
async function removeStaleSocket(socketPath: string) {
  const stat = await lstat(socketPath).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return;
    throw cause;
  });
  if (!stat) return;

  if (!stat.isSocket()) {
    throw new TypeError(
      `Control socket path exists and is not a socket: ${socketPath}`,
    );
  }

  const live = await isSocketConnectable(socketPath);
  if (live) {
    throw new Error(`Control socket already exists and is live: ${socketPath}`);
  }

  await unlink(socketPath).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code !== "ENOENT") throw cause;
  });
}

async function isSocketConnectable(socketPath: string) {
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection(socketPath);

    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });

    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function writeSocketMessage(
  socket: net.Socket,
  msg: ControlReply | ControlEndEvent,
) {
  socket.write(encodeControlMessage(msg));
}

/** Aborts when the client disconnects, so a pending request can stop. */
function closeSignal(socket: net.Socket): AbortSignal {
  const controller = new AbortController();
  if (socket.destroyed) {
    controller.abort(new Error("The control client disconnected"));
  } else {
    socket.once("close", () =>
      controller.abort(new Error("The control client disconnected")),
    );
  }
  return controller.signal;
}
