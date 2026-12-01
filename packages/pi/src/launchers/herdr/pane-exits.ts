import {createConnection} from "node:net";
import {z} from "zod";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";

const ACKNOWLEDGEMENT_TIMEOUT_MS = 10_000;

const SubscriptionStartedSchema = z.looseObject({
  result: z.looseObject({type: z.literal("subscription_started")}),
});
const PaneExitedEventSchema = z.looseObject({
  event: z.literal("pane_exited"),
  data: z.looseObject({
    pane_id: z.string(),
    workspace_id: z.string(),
  }),
});
const HerdrErrorResponseSchema = z.looseObject({
  error: z.looseObject({
    code: z.union([z.string(), z.number()]),
    message: z.string(),
  }),
});

type PaneExit = z.infer<typeof PaneExitedEventSchema>["data"];

type ExitWaiter = {
  resolve(): void;
  reject(cause: Error): void;
};

export type PaneExitSubscription = {
  watch(workspaceId: string, paneId: string): void;
  throwIfFailed(): void;
  waitForExit(signal: AbortSignal): Promise<void>;
  close(): void;
};

/** Opens a Herdr event subscription that can be correlated after pane creation. */
export async function subscribeToPaneExits(
  socketPath: string,
): Promise<PaneExitSubscription> {
  return PaneExitSubscriber.open(socketPath);
}

function rejectionError(cause: unknown): Error {
  return cause instanceof Error
    ? cause
    : new Error(errorMessage(cause), {cause});
}

/** Buffers Herdr pane exits until the launched pane identity is known. */
class PaneExitSubscriber implements PaneExitSubscription {
  private acknowledged = false;
  private buffer = "";
  private closed = false;
  private failure: Error | undefined;
  private readonly observedExits = new Set<string>();
  private target: string | undefined;
  private targetExited = false;
  private waiter: ExitWaiter | undefined;

  private constructor(
    private readonly socket: ReturnType<typeof createConnection>,
    private readonly resolveOpen: () => void,
    private readonly rejectOpen: (cause: Error) => void,
  ) {}

  static async open(socketPath: string): Promise<PaneExitSubscriber> {
    let subscription: PaneExitSubscriber;
    const opened = new Promise<void>((resolve, reject) => {
      const socket = createConnection(socketPath);
      subscription = new PaneExitSubscriber(socket, resolve, reject);
      subscription.listen();
    });

    await opened;
    return subscription!;
  }

  watch(workspaceId: string, paneId: string): void {
    this.target = PaneExitSubscriber.exitKey({
      workspace_id: workspaceId,
      pane_id: paneId,
    });
    this.targetExited = this.observedExits.has(this.target);
    if (this.targetExited) {
      this.waiter?.resolve();
      this.waiter = undefined;
    }
  }

  throwIfFailed(): void {
    if (this.failure) {
      throw this.failure;
    }
  }

  waitForExit(signal: AbortSignal): Promise<void> {
    try {
      signal.throwIfAborted();
      this.throwIfFailed();
    } catch (cause) {
      return Promise.reject(rejectionError(cause));
    }

    if (this.targetExited) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const cleanup = () => signal.removeEventListener("abort", onAbort);
      const onAbort = () => {
        cleanup();
        this.waiter = undefined;
        reject(rejectionError(signal.reason));
        this.close();
      };

      this.waiter = {
        resolve: () => {
          cleanup();
          resolve();
        },
        reject: (cause) => {
          cleanup();
          reject(cause);
        },
      };
      signal.addEventListener("abort", onAbort, {once: true});
    });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.socket.destroy();
  }

  private listen(): void {
    this.socket.setEncoding("utf8");
    this.socket.setTimeout(ACKNOWLEDGEMENT_TIMEOUT_MS);
    this.socket.on("connect", () => {
      this.socket.write(
        `${JSON.stringify({
          id: "agency:events:subscribe",
          method: "events.subscribe",
          params: {subscriptions: [{type: "pane.exited"}]},
        })}\n`,
      );
    });
    this.socket.on("data", (chunk: string) => this.onData(chunk));
    this.socket.on("timeout", () => {
      this.fail(
        new Error(
          `Herdr pane exit subscription acknowledgement timed out after ${ACKNOWLEDGEMENT_TIMEOUT_MS}ms`,
        ),
      );
    });
    this.socket.on("error", (cause) => {
      this.fail(
        new Error("Herdr pane exit subscription socket error", {cause}),
      );
    });
    this.socket.on("end", () => {
      this.fail(new Error("Herdr pane exit subscription closed unexpectedly"));
    });
    this.socket.on("close", () => {
      this.fail(new Error("Herdr pane exit subscription closed unexpectedly"));
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;

    while (true) {
      const newlineIndex = this.buffer.indexOf("\n");
      if (newlineIndex === -1) {
        return;
      }

      const line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.length === 0) {
        continue;
      }

      try {
        this.onLine(line);
      } catch (cause) {
        this.fail(
          cause instanceof Error
            ? cause
            : new Error("Invalid Herdr pane exit subscription response", {
                cause,
              }),
        );
        return;
      }
    }
  }

  private onLine(line: string): void {
    let payload: unknown;
    try {
      payload = JSON.parse(line);
    } catch (cause) {
      throw new SyntaxError(
        `Invalid Herdr pane exit subscription JSON: ${errorMessage(cause)}`,
        {cause},
      );
    }

    const errorResponse = HerdrErrorResponseSchema.safeParse(payload);
    if (errorResponse.success) {
      const {code, message} = errorResponse.data.error;
      throw new Error(
        `Herdr pane exit subscription error (${code}): ${message}`,
      );
    }

    if (!this.acknowledged) {
      const acknowledgement = SubscriptionStartedSchema.safeParse(payload);
      if (!acknowledgement.success) {
        throw new TypeError(
          `Invalid Herdr pane exit subscription acknowledgement:\n\n${z.prettifyError(acknowledgement.error)}`,
          {cause: acknowledgement.error},
        );
      }

      this.acknowledged = true;
      this.socket.setTimeout(0);
      this.resolveOpen();
      return;
    }

    const event = PaneExitedEventSchema.safeParse(payload);
    if (!event.success) {
      throw new TypeError(
        `Invalid Herdr pane exit event:\n\n${z.prettifyError(event.error)}`,
        {cause: event.error},
      );
    }

    this.recordExit(event.data.data);
  }

  private recordExit(exit: PaneExit): void {
    const key = PaneExitSubscriber.exitKey(exit);
    this.observedExits.add(key);
    if (key !== this.target) {
      return;
    }

    this.targetExited = true;
    this.waiter?.resolve();
    this.waiter = undefined;
  }

  private fail(cause: Error): void {
    if (this.closed || this.failure) {
      return;
    }

    this.failure = cause;
    if (!this.acknowledged) {
      this.rejectOpen(cause);
    }
    this.waiter?.reject(cause);
    this.waiter = undefined;
    this.closed = true;
    this.socket.destroy();
  }

  private static exitKey(exit: PaneExit): string {
    return `${exit.workspace_id}\u0000${exit.pane_id}`;
  }
}
