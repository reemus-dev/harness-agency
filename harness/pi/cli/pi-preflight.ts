import {type ChildProcess, spawn} from "node:child_process";
import path from "node:path";
import {Readable} from "node:stream";
import {text} from "node:stream/consumers";
import {z} from "zod";
import {isNodeSystemError} from "@reemus/harness-agency-core/utils/errors";
import {PiAgentSettingsSchema} from "../src/config.js";
import {PACKAGE_DIR} from "../src/package-dir.js";
import {
  extensionArgsWithoutExclusions,
  needsDiscovery,
} from "../src/subagent-tool/extension-args.js";

// The CLI holds none of Pi's code. Two parts of a launch need it: checking
// extra Pi flags, and turning extension exclusions into arguments. For those
// the CLI runs the `pi` on PATH with a helper as its only extension, so the Pi
// that will run the child answers with its own parser and discovery.

const PI_COMMAND = "pi";
// The build bundles this module into `dist/cli.mjs`. Run from source, the CLI
// has Pi load the helper's source, so the helper matches the CLI's code.
const HELPER_PATH = import.meta.filename.endsWith(".ts")
  ? path.join(import.meta.dirname, "pi-preflight-helper.ts")
  : path.join(PACKAGE_DIR, "dist", "preflight.mjs");

/** The helper reads its request from this variable. */
export const PREFLIGHT_REQUEST_ENV = "AGENCY_PREFLIGHT_REQUEST";
/** The helper writes its reply to this descriptor, which Pi never prints to. */
export const PREFLIGHT_REPLY_FD = 3;

/**
 * Pi loads the helper and nothing else: no other extension or resource, no
 * project files, no session. The helper exits before Pi reads a prompt.
 */
const HELPER_PI_ARGS = [
  "--no-extensions",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
  "--no-context-files",
  "--no-mcp",
  "--no-session",
  "--no-approve",
  "--print",
  "-e",
  HELPER_PATH,
];

export const PreflightRequestSchema = z.strictObject({
  cwd: z.string(),
  agencyExtensionPath: z.string(),
  replaceInstalledAgency: z.boolean().optional(),
  selection: PiAgentSettingsSchema.shape.extensions,
  /** The agent's own Pi flags. */
  flags: z.array(z.string()),
  /** The caller's extra Pi flags. */
  piArgs: z.array(z.string()),
});

export type PreflightRequest = z.infer<typeof PreflightRequestSchema>;

const PreflightSchema = z.strictObject({
  /** The model and thinking level that the extra flags select, if any. */
  model: z.string().optional(),
  thinking: z.string().optional(),
  extensions: z.strictObject({
    argv: z.array(z.string()),
    trustFlag: z.string().optional(),
  }),
});

export type Preflight = z.infer<typeof PreflightSchema>;

const PreflightReplySchema = z.discriminatedUnion("ok", [
  PreflightSchema.extend({ok: z.literal(true)}),
  z.strictObject({ok: z.literal(false), message: z.string()}),
]);

export type PreflightReply = z.infer<typeof PreflightReplySchema>;

/**
 * Checks a launch's extra Pi flags and works out its extension arguments. It
 * rejects with Pi's reason when the flags or the selection are invalid.
 */
export async function piPreflight(
  request: PreflightRequest,
): Promise<Preflight> {
  if (request.piArgs.length === 0 && !needsDiscovery(request)) {
    return {extensions: extensionArgsWithoutExclusions(request)};
  }

  const reply = await askPi(request);
  if (!reply.ok) throw new Error(reply.message);

  const {ok: _ok, ...preflight} = reply;
  return preflight;
}

async function askPi(request: PreflightRequest): Promise<PreflightReply> {
  const child = spawn(PI_COMMAND, HELPER_PI_ARGS, {
    env: {...process.env, [PREFLIGHT_REQUEST_ENV]: JSON.stringify(request)},
    stdio: ["ignore", "ignore", "pipe", "pipe"],
  });
  const replyStream = child.stdio[PREFLIGHT_REPLY_FD];
  if (!child.stderr || !(replyStream instanceof Readable)) {
    throw new Error("Could not open the pipes to Pi");
  }

  let exitCode: number | null;
  let reply: string;
  let stderr: string;
  try {
    [exitCode, reply, stderr] = await Promise.all([
      exited(child),
      text(replyStream),
      text(child.stderr),
    ]);
  } catch (error) {
    if (isNodeSystemError(error) && error.code === "ENOENT") {
      throw new Error(
        "Could not run `pi`: it is not on PATH. Agency asks Pi to check " +
          "extra Pi flags and extension exclusions.",
        {cause: error},
      );
    }
    throw error;
  }

  if (!reply) {
    throw new Error(
      `Pi exited with code ${exitCode} before it answered Agency's launch ` +
        `check.\n${stderr.trim()}`,
    );
  }
  return PreflightReplySchema.parse(JSON.parse(reply));
}

function exited(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
}
