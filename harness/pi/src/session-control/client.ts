import {randomUUID} from "node:crypto";
import net from "node:net";
import {TimeoutError} from "es-toolkit";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {
  CONTROL_PROTOCOL_VERSION,
  type ControlEndEvent,
  type ControlReply,
  type ControlRequest,
  type ControlStartData,
  type ControlStatus,
  decodeControlEndEventLine,
  decodeControlReplyLine,
  encodeControlMessage,
  readControlLines,
} from "./protocol.js";

const CONNECT_RETRY_MS = 25;
const DEFAULT_ABORT_REASON = "Control client operation aborted";
const CLIENT_CLOSED_MESSAGE = "Control socket client is closed";
const SOCKET_CLOSED_MESSAGE =
  "Control socket closed before a matching message arrived";

export type ControlClientOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

type OperationScope = {
  signal: AbortSignal;
  close(): void;
};

/** A request without its envelope, as each command method supplies it. */
type ControlRequestBody = ControlRequest extends infer R
  ? R extends ControlRequest
    ? Omit<R, "v" | "type" | "id">
    : never
  : never;

type PendingReply = {
  resolve(reply: ControlReply): void;
  reject(cause: Error): void;
};

type PendingEnd = {
  resolve(event: ControlEndEvent): void;
  reject(cause: Error): void;
};

/** Connected client for a child Agency control socket. */
export class ControlSocketClient {
  private buffer = "";
  private closed = false;
  private closeReason: Error | undefined;
  private endEvent: ControlEndEvent | undefined;
  private readonly endWaiters = new Set<PendingEnd>();
  private readonly pendingReplies = new Map<string, PendingReply>();

  private constructor(
    private readonly socket: net.Socket,
    private readonly defaults: ControlClientOptions,
  ) {
    socket.setEncoding("utf8");
    socket.on("data", this.onData);
    socket.once("error", this.onError);
    socket.once("close", this.onClose);
  }

  /** Connects to the child control socket, retrying until ready or aborted. */
  static async connect(
    socketPath: string,
    options: ControlClientOptions = {},
  ): Promise<ControlSocketClient> {
    const scope = createScope(options, "Timed out waiting for control socket");

    try {
      const socket = await connectWithRetry(socketPath, scope);
      // The timeout is connect-scoped: persist only the signal so the
      // startup deadline does not bleed into waitForEnd/status/abort.
      return new ControlSocketClient(socket, {signal: options.signal});
    } finally {
      scope.close();
    }
  }

  /** Requests the current child status over the connected socket. */
  async status(options: ControlClientOptions = {}): Promise<ControlStatus> {
    const reply = await this.request({command: "status"}, options);

    if (!reply.ok) {
      throw new TypeError(reply.error);
    }

    const {data} = reply;
    if (data === undefined) {
      throw new TypeError(
        "Status request received a reply without status data",
      );
    }

    return data;
  }

  /** Requests child abort over the connected socket. */
  async abort(options: ControlClientOptions = {}): Promise<void> {
    const reply = await this.request({command: "abort"}, options);

    if (!reply.ok) {
      throw new TypeError(reply.error);
    }

    if ("data" in reply) {
      throw new TypeError("Abort request received a status reply");
    }
  }

  /**
   * Hands the child its task. Rejects with the child's reason when it cannot
   * run it, such as a failed activation or another Agency version.
   */
  async start(
    data: ControlStartData,
    options: ControlClientOptions = {},
  ): Promise<void> {
    const reply = await this.request({command: "start", data}, options);
    if (!reply.ok) throw new Error(reply.error);
  }

  /** Waits for the terminal child lifecycle event. */
  async waitForEnd(
    options: ControlClientOptions = {},
  ): Promise<ControlEndEvent> {
    if (this.endEvent) return this.endEvent;

    const scope = createScope(
      {...this.defaults, ...options},
      "Timed out waiting for control end event",
    );

    try {
      scope.signal.throwIfAborted();
      this.assertOpen();

      const status = await this.status({signal: scope.signal});
      if (status.endEvent) {
        this.endEvent = status.endEvent;
        return status.endEvent;
      }

      if (this.endEvent !== undefined) return this.endEvent;

      return await new Promise<ControlEndEvent>((resolve, reject) => {
        const cleanup = () => {
          scope.signal.removeEventListener("abort", onAbort);
          this.endWaiters.delete(waiter);
        };
        const onAbort = () => {
          cleanup();
          reject(toError(scope.signal.reason));
        };
        const waiter: PendingEnd = {
          resolve(event) {
            cleanup();
            resolve(event);
          },
          reject(cause) {
            cleanup();
            reject(cause);
          },
        };

        this.endWaiters.add(waiter);
        scope.signal.addEventListener("abort", onAbort, {once: true});
      });
    } finally {
      scope.close();
    }
  }

  /** Closes the socket and rejects active operations. */
  close(): void {
    if (this.closed) return;

    this.closeReason = new Error(CLIENT_CLOSED_MESSAGE);
    this.socket.destroy();
  }

  [Symbol.dispose](): void {
    this.close();
  }

  private async request(
    body: ControlRequestBody,
    options: ControlClientOptions,
  ): Promise<ControlReply> {
    const scope = createScope(
      {...this.defaults, ...options},
      "Timed out waiting for control reply",
    );
    const request: ControlRequest = {
      v: CONTROL_PROTOCOL_VERSION,
      type: "request",
      id: randomUUID(),
      ...body,
    };

    try {
      scope.signal.throwIfAborted();
      this.assertOpen();

      return await new Promise<ControlReply>((resolve, reject) => {
        const cleanup = () => {
          scope.signal.removeEventListener("abort", onAbort);
          this.pendingReplies.delete(request.id);
        };
        const onAbort = () => {
          cleanup();
          reject(toError(scope.signal.reason));
        };
        const pending: PendingReply = {
          resolve(reply) {
            cleanup();
            resolve(reply);
          },
          reject(cause) {
            cleanup();
            reject(cause);
          },
        };

        this.pendingReplies.set(request.id, pending);
        scope.signal.addEventListener("abort", onAbort, {once: true});

        try {
          this.socket.write(encodeControlMessage(request));
        } catch (cause) {
          pending.reject(toError(cause));
        }
      });
    } finally {
      scope.close();
    }
  }

  private readonly onData = (chunk: string) => {
    const parsed = readControlLines({buffer: this.buffer, chunk});
    this.buffer = parsed.buffer;

    for (const line of parsed.lines) {
      if (line.trim() === "") continue;
      this.handleLine(line);
    }
  };

  private readonly onError = (cause: Error) => {
    this.fail(cause);
  };

  private readonly onClose = () => {
    this.closed = true;
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);

    const cause = this.closeReason ?? new Error(SOCKET_CLOSED_MESSAGE);
    this.closeReason = cause;
    this.rejectPending(cause);
    this.rejectEndWaiters(cause);
  };

  private handleLine(line: string) {
    const reply = decodeControlReplyLine(line);
    if (reply.ok) {
      this.pendingReplies.get(reply.value.id)?.resolve(reply.value);
      return;
    }

    const event = decodeControlEndEventLine(line);
    if (event.ok) {
      this.endEvent = event.value;
      this.resolveEndWaiters(event.value);
      return;
    }

    this.fail(
      new TypeError(`Invalid control socket message:\n\n${reply.error}`),
    );
  }

  private fail(cause: Error) {
    this.closeReason = cause;
    this.rejectPending(cause);
    this.rejectEndWaiters(cause);
    this.socket.destroy(cause);
  }

  private assertOpen() {
    if (this.closed) {
      throw this.closeReason ?? new Error(CLIENT_CLOSED_MESSAGE);
    }
  }

  private rejectPending(cause: Error) {
    for (const pending of this.pendingReplies.values()) {
      pending.reject(cause);
    }
    this.pendingReplies.clear();
  }

  private resolveEndWaiters(event: ControlEndEvent) {
    for (const waiter of this.endWaiters) {
      waiter.resolve(event);
    }
    this.endWaiters.clear();
  }

  private rejectEndWaiters(cause: Error) {
    for (const waiter of this.endWaiters) {
      waiter.reject(cause);
    }
    this.endWaiters.clear();
  }
}

async function connectWithRetry(
  socketPath: string,
  scope: OperationScope,
): Promise<net.Socket> {
  while (true) {
    scope.signal.throwIfAborted();

    try {
      return await connect(socketPath, scope);
    } catch {
      scope.signal.throwIfAborted();
      await sleep(CONNECT_RETRY_MS, scope);
    }
  }
}

function connect(
  socketPath: string,
  scope: OperationScope,
): Promise<net.Socket> {
  scope.signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);

    const cleanup = () => {
      socket.off("connect", onConnect);
      socket.off("error", onError);
      scope.signal.removeEventListener("abort", onAbort);
    };

    const onConnect = () => {
      cleanup();
      resolve(socket);
    };

    const onError = (cause: Error) => {
      cleanup();
      closeSocket(socket);
      reject(cause);
    };

    const onAbort = () => {
      cleanup();
      closeSocket(socket);
      reject(toError(scope.signal.reason));
    };

    socket.once("connect", onConnect);
    socket.once("error", onError);
    scope.signal.addEventListener("abort", onAbort, {once: true});
  });
}

function createScope(
  options: ControlClientOptions,
  timeoutMessage: string,
): OperationScope {
  const {signal, timeoutMs} = options;
  const controller = new AbortController();
  let timeout: NodeJS.Timeout | undefined;

  const abort = () => {
    const err = toError(signal?.reason ?? DEFAULT_ABORT_REASON);
    controller.abort(err);
  };

  if (signal?.aborted) {
    abort();
  } else {
    signal?.addEventListener("abort", abort, {once: true});
  }

  if (timeoutMs !== undefined) {
    timeout = setTimeout(() => {
      const err = new TimeoutError(`${timeoutMessage} after ${timeoutMs}ms`);
      controller.abort(err);
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    close() {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
    },
  };
}

function sleep(ms: number, scope: OperationScope): Promise<void> {
  scope.signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    const cleanup = () => {
      clearTimeout(timeout);
      scope.signal.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      cleanup();
      reject(toError(scope.signal.reason));
    };

    scope.signal.addEventListener("abort", onAbort, {once: true});
  });
}

function closeSocket(socket: net.Socket): void {
  socket.end();
  socket.destroy();
}

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(errorMessage(cause));
}
