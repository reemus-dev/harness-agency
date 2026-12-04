import {readFile} from "node:fs/promises";
import {stripVTControlCharacters} from "node:util";
import {TimeoutError} from "es-toolkit";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {unindent} from "@reemus/harness-agency-core/utils/text";
import type {Agent, AgentModelTarget} from "../config.js";
import {AGENCY_PACKAGE_NAME, AGENCY_VERSION} from "../constants.js";
import type {
  SubagentLauncher,
  SubagentLaunchHandle,
} from "../launchers/launcher.js";
import type {LaunchRef} from "../launchers/refs.js";
import {
  type ControlClientOptions,
  ControlSocketClient,
} from "../session-control/client.js";
import type {
  ControlEndEvent,
  ControlUsage,
} from "../session-control/protocol.js";
import {
  prepareSubagentSpawn,
  type SubagentSpawnCommand,
  type SubagentSpawnDetails,
  type SubagentSpawnParams,
} from "./spawn.js";

/**
 * Backstop deadline for a child to bind its control socket, and again for it to
 * begin its task.
 */
const STARTUP_TIMEOUT_MS = 30_000;

export const RESPONSE_MAX_LINES = 2000;
export const RESPONSE_MAX_BYTES = 50 * 1024;

/**
 * Whether a response is too large to hand back inline. It then goes to a file
 * that the caller can read.
 */
export function isResponseTooLarge(response: string): boolean {
  return (
    response.split("\n").length > RESPONSE_MAX_LINES ||
    Buffer.byteLength(response, "utf8") > RESPONSE_MAX_BYTES
  );
}

export type SubagentControlSocket = Pick<
  ControlSocketClient,
  "abort" | "close" | "status" | "waitForEnd"
>;

export type CreateSubagentParams = SubagentSpawnParams & {
  name: string;
  launcher: SubagentLauncher;
  variant?: string;
  signal?: AbortSignal;
};

export type SubagentResult =
  | {
      status: "completed";
      resultText?: string;
    }
  | {
      status: "failed";
      reason: Exclude<ControlEndEvent["reason"], "agent_completed">;
      errorMessage?: string;
    };

export class SubagentStartupError extends Error {
  constructor(
    cause: unknown,
    public readonly details: SubagentSpawnDetails,
  ) {
    super(errorMessage(cause), {cause});
    this.name = "SubagentStartupError";
  }
}

export class Subagent {
  private readonly onAbort: (() => void) | undefined;
  private stopPromise: Promise<void> | undefined;

  constructor(
    public readonly cwd: string,
    public readonly agent: Agent,
    public readonly name: string,
    public readonly details: SubagentSpawnDetails,
    public readonly command: SubagentSpawnCommand,
    public readonly socket: SubagentControlSocket,
    private readonly handle: SubagentLaunchHandle,
    public readonly signal?: AbortSignal,
    public readonly modelTarget?: AgentModelTarget,
    public readonly variant?: string,
  ) {
    if (signal) {
      this.onAbort = () => void this.stop();

      if (signal.aborted) {
        void this.stop();
      } else {
        signal.addEventListener("abort", this.onAbort, {once: true});
      }
    }
  }

  static async create(params: CreateSubagentParams): Promise<Subagent> {
    const {cwd, name, agent, launcher, signal} = params;
    signal?.throwIfAborted();

    const {details, command} = await prepareSubagentSpawn(params);
    const {controlSocketPath, stderrLogPath} = details;

    let handle: SubagentLaunchHandle | undefined;
    let socket: ControlSocketClient | undefined;

    try {
      handle = await launcher.start({name, command, details});
      signal?.throwIfAborted();

      socket = await connectControlSocket({
        socketPath: controlSocketPath,
        handle,
        signal,
      });
      // The child gets its task only from its own Agency, so a child whose
      // Agency is missing, broken, or another version never runs it.
      await socket
        .start(
          {agencyVersion: AGENCY_VERSION, promptPath: details.promptPath},
          {signal, timeoutMs: STARTUP_TIMEOUT_MS},
        )
        .catch((cause: unknown) => {
          if (!(cause instanceof TimeoutError)) throw cause;
          throw new TypeError(
            `The subagent did not start its task within ${STARTUP_TIMEOUT_MS / 1000} s. Pi rejects a task when the model or its credentials are missing, and shows why in the subagent's tab.`,
            {cause},
          );
        });

      signal?.throwIfAborted();

      return new Subagent(
        cwd,
        agent,
        name,
        details,
        command,
        socket,
        handle,
        signal,
        params.modelTarget,
        params.variant,
      );
    } catch (cause) {
      socket?.close();
      await handle?.stop().catch(() => {});
      const error = await augmentStartupError(cause, stderrLogPath);
      throw new SubagentStartupError(error, details);
    }
  }

  /** The child's result, and the usage of its replies to the task. */
  async waitForResult(options: ControlClientOptions = {}): Promise<{
    result: SubagentResult;
    usage: readonly ControlUsage[];
  }> {
    const end = await this.socket.waitForEnd(options);
    const usage = "usage" in end ? (end.usage ?? []) : [];
    return {result: toSubagentResult(end), usage};
  }

  get launch(): LaunchRef {
    return this.handle.ref;
  }

  async stop(): Promise<void> {
    this.stopPromise ??= this.stopNow();
    return this.stopPromise;
  }

  /**
   * Lets this process go while the child keeps running in its tab. A later
   * parent process reconnects through the control socket and closes the tab by
   * its launch ref.
   */
  detach(): void {
    this.removeAbortListener();
    this.socket.close();
    this.handle.release();
  }

  private async stopNow(): Promise<void> {
    this.removeAbortListener();
    this.socket.close();
    await this.handle.stop();
  }

  private removeAbortListener() {
    if (this.onAbort) {
      this.signal?.removeEventListener("abort", this.onAbort);
    }
  }
}

/** Maps a terminal control end event to the tool-facing result. */
export function toSubagentResult(end: ControlEndEvent): SubagentResult {
  switch (end.reason) {
    case "agent_completed": {
      return {status: "completed", resultText: end.resultText};
    }
    case "agent_aborted": {
      const message = end.errorMessage ?? end.stopReason ?? undefined;
      return {status: "failed", reason: end.reason, errorMessage: message};
    }
    case "agent_failed": {
      const message = end.errorMessage ?? end.stopReason ?? undefined;
      return {status: "failed", reason: end.reason, errorMessage: message};
    }
    case "activation_failed": {
      return {
        status: "failed",
        reason: end.reason,
        errorMessage: end.message,
      };
    }
    case "render_failed": {
      return {
        status: "failed",
        reason: end.reason,
        errorMessage: end.errorMessage,
      };
    }
  }
}

/** Races child readiness against the launched process exiting. */
async function connectControlSocket(params: {
  handle: SubagentLaunchHandle;
  socketPath: string;
  signal?: AbortSignal;
}): Promise<ControlSocketClient> {
  const {socketPath, handle, signal} = params;
  const connectCancellation = new AbortController();
  const connectSignal = signal
    ? AbortSignal.any([signal, connectCancellation.signal])
    : connectCancellation.signal;
  const exitWatch = new AbortController();
  let connectedClient: ControlSocketClient | undefined;
  let raceFinished = false;

  const connecting = ControlSocketClient.connect(socketPath, {
    signal: connectSignal,
    timeoutMs: STARTUP_TIMEOUT_MS,
  }).then((client) => {
    connectedClient = client;
    if (raceFinished) {
      client.close();
    }
    return client;
  });

  try {
    const client = await Promise.race([
      connecting,
      handle.waitForExit(exitWatch.signal).then(() => {
        throw new Error(
          "Subagent pane exited before binding its control socket",
        );
      }),
    ]);
    raceFinished = true;
    exitWatch.abort();
    return client;
  } catch (cause) {
    raceFinished = true;
    connectCancellation.abort();
    exitWatch.abort();
    connectedClient?.close();
    if (cause instanceof TimeoutError) {
      throw new TypeError(
        `The subagent's Pi did not start Agency within ${STARTUP_TIMEOUT_MS / 1000} s, so it got no task. Check that Pi loads Agency, such as with \`pi install npm:${AGENCY_PACKAGE_NAME}\`.`,
        {cause},
      );
    }
    throw cause;
  }
}

/**
 * Folds any child stderr captured during a failed startup into the thrown
 * error. A child that crashes before binding the control socket leaves no
 * socket `end` event, so the redirected stderr file is the only signal of what
 * actually went wrong.
 */
async function augmentStartupError(
  cause: unknown,
  stderrLogPath: string,
): Promise<unknown> {
  const captured = await readStderrLog(stderrLogPath);
  if (!captured) return cause;

  const message = unindent`
    ${errorMessage(cause)}
    
    Stderr (${stderrLogPath}):
    ${captured}
  `;

  return new Error(message, {cause});
}

async function readStderrLog(stderrLogPath: string) {
  let raw: string;
  try {
    raw = await readFile(stderrLogPath, "utf8");
  } catch {
    return;
  }

  const text = stripVTControlCharacters(raw).trim();
  return text.length > 0 ? text : undefined;
}
