import {type ExecException, execFile} from "node:child_process";
import {z} from "zod";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {unindent} from "@reemus/harness-agency-core/utils/text";

/** Rex's exit status for a target that matched nothing, or several. */
const TARGET_EXIT_CODE = 3;
const NOT_FOUND_PATTERN = / not found\b/u;

const SessionListSchema = z.looseObject({
  sessions: z.array(z.looseObject({session_id: z.string(), label: z.string()})),
});
const SessionCreatedSchema = z.looseObject({session_id: z.string()});
const WindowCreatedSchema = z.looseObject({
  window_id: z.string(),
  block_ids: z.tuple([z.string()]),
});
const WindowListSchema = z.looseObject({
  windows: z.array(z.looseObject({window_id: z.string(), label: z.string()})),
});
/** `rex wait --json` payload for a program exit or its block closing. */
const WaitEndSchema = z.union([
  z.looseObject({exit_code: z.number()}),
  z.looseObject({block_id: z.string()}),
]);

type RexWindow = {
  id: string;
  label: string;
};

type CreateWindowInput = {
  sessionId: string;
  label: string;
  cwd: string;
  command: string[];
};

export type RexClient = {
  findSession(label: string): Promise<string | undefined>;
  createSession(label: string): Promise<string>;
  createWindow(
    input: CreateWindowInput,
  ): Promise<{windowId: string; blockId: string}>;
  listWindows(sessionId: string): Promise<RexWindow[]>;
  closeWindow(sessionId: string, windowId: string): Promise<void>;
  /** Closes a block and ends its program. Absence counts as closed. */
  closeBlock(sessionId: string, blockId: string): Promise<void>;
  /**
   * Resolves once the block's program has exited, including before the call or
   * by the block closing. Aborting stops only the watch.
   */
  waitForExit(
    sessionId: string,
    blockId: string,
    signal: AbortSignal,
  ): Promise<void>;
};

/** Creates a typed client for the Rex CLI. */
export function createRexClient(): RexClient {
  return {
    async findSession(label) {
      const {sessions} = parseRexJson(
        await runRexCommand(["ls", "--json"]),
        SessionListSchema,
        "ls",
      );
      return sessions.find((session) => session.label === label)?.session_id;
    },

    async createSession(label) {
      const {session_id} = parseRexJson(
        await runRexCommand([
          "api",
          "call",
          "session.create",
          JSON.stringify({label}),
        ]),
        SessionCreatedSchema,
        "session.create",
      );
      return session_id;
    },

    async createWindow(input) {
      const {window_id, block_ids} = parseRexJson(
        await runRexCommand([
          "window",
          "new",
          "-s",
          input.sessionId,
          input.label,
          "--focus=false",
          "--shell=none",
          "-c",
          input.cwd,
          "--json",
          "--",
          ...input.command,
        ]),
        WindowCreatedSchema,
        "window new",
      );
      return {windowId: window_id, blockId: block_ids[0]};
    },

    async listWindows(sessionId) {
      const {windows} = parseRexJson(
        await runRexCommand(["window", "ls", "-s", sessionId, "--json"]),
        WindowListSchema,
        "window ls",
      );
      return windows.map((window) => ({
        id: window.window_id,
        label: window.label,
      }));
    },

    async closeWindow(sessionId, windowId) {
      await runRexCommand(["window", "close", "-s", sessionId, windowId]);
    },

    async closeBlock(sessionId, blockId) {
      try {
        await runRexCommand([
          "api",
          "call",
          "-s",
          sessionId,
          "block.close",
          JSON.stringify({block_id: blockId}),
        ]);
      } catch (cause) {
        if (!(cause instanceof RexNotFoundError)) throw cause;
      }
    },

    async waitForExit(sessionId, blockId, signal) {
      try {
        await runRexCommand(["wait", "-s", sessionId, blockId, "--json"], {
          signal,
        });
      } catch (cause) {
        signal.throwIfAborted();
        // `rex wait` exits with the program's status, which can match its
        // own failure codes, so only an end payload confirms an exit. A
        // block already gone has exited too.
        if (cause instanceof RexNotFoundError) return;
        if (cause instanceof RexCommandError && isWaitEnd(cause.stdout)) return;
        throw cause;
      }
    },
  };
}

// ─── Command Execution ───

class RexCommandError extends Error {
  constructor(
    message: string,
    public readonly stdout: string,
    options: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RexCommandError";
  }
}

/** Full IDs never match several targets, so absence is the only cause. */
class RexNotFoundError extends RexCommandError {
  override name = "RexNotFoundError";
}

type ExecResult = {
  stdout: string;
  stderr: string;
  error: ExecException | null;
};

async function runRexCommand(
  argv: string[],
  options: {signal?: AbortSignal} = {},
): Promise<string> {
  const {
    stdout,
    stderr,
    error: cause,
  }: ExecResult = await new Promise((resolve) => {
    execFile(
      "rex",
      argv,
      {encoding: "utf8", signal: options.signal},
      (error, out, err) => resolve({error, stdout: out, stderr: err}),
    );
  });

  if (!cause) {
    return stdout.trim();
  }

  if (cause.code === "ENOENT") {
    throw new Error(
      "Rex CLI not found on PATH — install it from https://www.superlogical.com/rex to launch subagents in Rex.",
      {cause},
    );
  }

  if (typeof cause.code !== "number") {
    throw new TypeError(`Failed to run rex: ${errorMessage(cause)}`, {cause});
  }

  const cmd = ["rex", ...argv].join(" ");
  const message = unindent`
    Rex error (code=${cause.code}) while running ${cmd}: ${errorMessage(cause)}
    Stdout: ${stdout.trim() || "<empty>"}
    Stderr: ${stderr.trim() || "<empty>"}
  `;

  const notFound =
    cause.code === TARGET_EXIT_CODE && NOT_FOUND_PATTERN.test(stderr);
  throw notFound
    ? new RexNotFoundError(message, stdout, {cause})
    : new RexCommandError(message, stdout, {cause});
}

function isWaitEnd(stdout: string): boolean {
  try {
    return WaitEndSchema.safeParse(JSON.parse(stdout)).success;
  } catch {
    return false;
  }
}

function parseRexJson<T>(
  stdout: string,
  schema: z.ZodType<T>,
  commandName: string,
): T {
  try {
    return schema.parse(JSON.parse(stdout));
  } catch (cause) {
    if (cause instanceof z.ZodError) {
      throw new TypeError(
        `Invalid Rex ${commandName} response:\n\n${z.prettifyError(cause)}`,
        {cause},
      );
    }
    throw new SyntaxError(
      `Invalid Rex ${commandName} JSON response: ${errorMessage(cause)}`,
      {cause},
    );
  }
}
