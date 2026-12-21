import {randomBytes} from "node:crypto";
import {mkdir, readdir, stat, writeFile} from "node:fs/promises";
import path from "node:path";
import {z} from "zod";
import {AGENCY_DIR_ENV} from "@reemus/harness-agency-core";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {readJsonFileIfExists} from "@reemus/harness-agency-core/utils/filesystem";
import type {Agent, AgentModelTarget} from "../config.js";
import {
  AGENCY_CONTROL_SOCKET_ENV,
  AGENCY_END_FILE_ENV,
  AGENCY_PARENT_SESSION_ID_ENV,
  AGENCY_PI_EXTENSION_ENV,
  AGENCY_PROJECT_TRUST_ENV,
  AGENCY_SUBAGENT_ID_ENV,
  agencySessionsRoot,
  ensureAgencyTempDirectory,
  slugifyAbsolutePath,
} from "../constants.js";
import {projectTrustEnv} from "../project-trust-env.js";
import type {ExtensionArgs} from "./extension-args.js";

export type SubagentSpawnParams = {
  cwd: string;
  agent: Agent;
  prompt: string;
  continuationId?: string;
  /** The child's extension arguments, worked out from the agent's settings. */
  extensions: ExtensionArgs;
  /**
   * Whether the parent read the project's Agency config, which the child
   * follows.
   */
  projectTrusted: boolean;
  /** The global Agency folder, which the child reads too. */
  agencyDir: string;
  /**
   * Pi's config folder, absolute, in which the parent resolved the child's
   * trust and extensions. The child uses it too.
   */
  piAgentDir: string;
  /** Run directory group under the cwd slug, one path segment. */
  group: string;
  /** Spawning Pi session, when the parent is one. */
  sessionId?: string;
  modelTarget?: AgentModelTarget;
  /**
   * Caller environment whose values replace the agent's and model target's env
   * for the keys they declare. Never persisted.
   */
  callerEnv?: Readonly<Record<string, string | undefined>>;
  /**
   * Extra Pi flags for this invocation, placed after the agent's flags so they
   * win. The caller has checked them with Pi's parser.
   */
  piArgs?: readonly string[];
};

export type SubagentSpawnDetails = {
  dir: string;
  continuationId: string;
  invocation: number;
  promptPath: string;
  sessionPath: string;
  controlSocketPath: string;
  /** Where the child persists its final status. */
  endFilePath: string;
  /**
   * A crash before the control socket binds cannot be diagnosed easily. By
   * redirecting the Pi command stderr to a file, we can diagnose what went
   * wrong.
   */
  stderrLogPath: string;
};

export type SubagentSpawnCommand = {
  cwd: string;
  command: string;
  argv: string[];
  env: Record<string, string>;
};

export type PreparedSubagentSpawn = {
  details: SubagentSpawnDetails;
  command: SubagentSpawnCommand;
};

export class SubagentContinuationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SubagentContinuationError";
  }
}

export class SubagentPreparationError extends Error {
  constructor(
    cause: unknown,
    public readonly details: SubagentSpawnDetails,
  ) {
    super(errorMessage(cause), {cause});
    this.name = "SubagentPreparationError";
  }
}

const PI_COMMAND = "pi";
const AGENCY_ENV_PREFIX = "AGENCY_";
const PI_AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";
/**
 * The token a terminal gives Pi to report how to resume it (OSC 7577). A
 * resumed child would lose its Agency environment and run as a primary session,
 * so children get an empty one, which Pi treats as none.
 */
const PI_PROGRAM_RESUME_TOKEN_ENV = "OSC7577_TOKEN";

const SUBAGENT_TEMP_DIR = "subagents";
const CONTINUATION_ID_RANDOM_BYTES = 8;
export const CONTINUATION_ID_PATTERN = /^[0-9a-f]{16}$/u;
const PROMPT_FILE_PATTERN = /^prompt-(\d+)\.md$/u;
const STATE_FILENAME = "state.json";
const DIR_MODE = 0o700;
const DATA_FILE_MODE = 0o600;

const ContinuationStateSchema = z.strictObject({
  env: z.record(z.string(), z.string()),
});

type ContinuationState = z.infer<typeof ContinuationStateSchema>;

/**
 * Allocates one subagent run directory, writes its durable state and prompt,
 * and builds the Pi command that launches the child.
 */
export async function prepareSubagentSpawn(
  params: SubagentSpawnParams,
): Promise<PreparedSubagentSpawn> {
  assertAbsolutePath("cwd", params.cwd);
  assertPathSegment("group", params.group);

  const details = await createSpawnDetails(params);

  try {
    const state = await loadOrCreateContinuationState(params, details.dir);
    const command = buildSpawnCommand(params, details, state.env);

    await writeFile(details.promptPath, params.prompt, {
      encoding: "utf8",
      mode: DATA_FILE_MODE,
      flag: "wx",
    });

    return {details, command};
  } catch (cause) {
    throw new SubagentPreparationError(cause, details);
  }
}

function buildSpawnCommand(
  input: SubagentSpawnParams,
  run: SubagentSpawnDetails,
  targetEnv: Record<string, string>,
): SubagentSpawnCommand {
  const modelTarget = input.continuationId ? undefined : input.modelTarget;
  const {extensions} = input;

  const env: Record<string, string> = {
    ...input.agent.settings.env,
    ...targetEnv,
  };

  for (const key of Object.keys(env)) {
    if (key.startsWith(AGENCY_ENV_PREFIX)) continue;
    const callerValue = input.callerEnv?.[key];
    if (callerValue !== undefined) env[key] = callerValue;
  }

  // The child starts from a login shell, without this process's environment.
  // These keys are set last, so neither the agent's env nor the caller's can
  // replace them.
  env[PI_AGENT_DIR_ENV] = input.piAgentDir;
  env[PI_PROGRAM_RESUME_TOKEN_ENV] = "";
  env[AGENCY_DIR_ENV] = input.agencyDir;
  env[AGENCY_SUBAGENT_ID_ENV] = input.agent.id;
  env[AGENCY_CONTROL_SOCKET_ENV] = run.controlSocketPath;
  env[AGENCY_END_FILE_ENV] = run.endFilePath;
  env[AGENCY_PROJECT_TRUST_ENV] = projectTrustEnv(
    input.cwd,
    input.projectTrusted,
  );

  // The child's own subagents load the same Agency.
  const agencyExtension = process.env[AGENCY_PI_EXTENSION_ENV];
  if (agencyExtension) env[AGENCY_PI_EXTENSION_ENV] = agencyExtension;
  if (input.sessionId === undefined) {
    delete env[AGENCY_PARENT_SESSION_ID_ENV];
  } else {
    env[AGENCY_PARENT_SESSION_ID_ENV] = input.sessionId;
  }

  return {
    cwd: input.cwd,
    command: PI_COMMAND,
    argv: [
      ...extensions.argv,
      "--session",
      run.sessionPath,
      // Ahead of the configured flags, where one that lacks its value cannot
      // take this as the value.
      ...(extensions.trustFlag ? [extensions.trustFlag] : []),
      ...buildAgentRuntimeArgv(modelTarget),
      ...input.agent.settings.flags,
      ...(input.piArgs ?? []),
    ],
    env,
  };
}

async function loadOrCreateContinuationState(
  params: SubagentSpawnParams,
  dir: string,
): Promise<ContinuationState> {
  const statePath = path.join(dir, STATE_FILENAME);

  if (params.continuationId) {
    const state = await readJsonFileIfExists(statePath);
    return state === null ? {env: {}} : ContinuationStateSchema.parse(state);
  }

  const state = ContinuationStateSchema.parse({
    env: params.modelTarget?.env ?? {},
  });
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: "utf8",
    mode: DATA_FILE_MODE,
    flag: "wx",
  });
  return state;
}

function buildAgentRuntimeArgv(target: AgentModelTarget | undefined): string[] {
  if (!target) return [];

  const argv: string[] = [];

  if (target.model !== "default") {
    argv.push("--model", target.model);
  }

  if (target.thinking !== "default") {
    argv.push("--thinking", target.thinking);
  }

  return argv;
}

async function createSpawnDetails(
  params: SubagentSpawnParams,
): Promise<SubagentSpawnDetails> {
  const tempDir = await ensureSubagentTempDir();
  const parentDir = path.join(
    agencySessionsRoot(params.agencyDir),
    slugifyAbsolutePath(params.cwd),
    params.group,
  );
  const continuationId =
    params.continuationId ??
    randomBytes(CONTINUATION_ID_RANDOM_BYTES).toString("hex");
  assertContinuationId(continuationId);

  const dir = path.join(parentDir, continuationId);
  const invocation = params.continuationId
    ? await nextInvocation(dir)
    : await createContinuation(dir);
  const invocationId = `${continuationId}-${invocation}`;

  return {
    dir,
    continuationId,
    invocation,
    promptPath: path.join(dir, `prompt-${invocation}.md`),
    sessionPath: path.join(dir, "session.jsonl"),
    endFilePath: path.join(dir, `end-${invocation}.json`),
    // Socket + stderr are runtime-only and keyed by invocation. They live in
    // the shared temp dir, not the durable data dir. Keeping stderr off the
    // slugged path also keeps it free of shell metacharacters for the launch
    // shell's redirect.
    controlSocketPath: path.join(tempDir, `${invocationId}.sock`),
    stderrLogPath: path.join(tempDir, `${invocationId}.log`),
  };
}

/** Creates a new continuation dir, failing if the ID already exists. */
async function createContinuation(dir: string): Promise<number> {
  await mkdir(path.dirname(dir), {recursive: true, mode: DIR_MODE});
  await mkdir(dir, {mode: DIR_MODE});
  return 1;
}

async function nextInvocation(dir: string): Promise<number> {
  const sessionPath = path.join(dir, "session.jsonl");

  let sessionStat;
  try {
    sessionStat = await stat(sessionPath);
  } catch {
    throw new SubagentContinuationError(
      `Subagent continuation not found: ${path.basename(dir)}`,
    );
  }

  if (!sessionStat.isFile()) {
    throw new SubagentContinuationError(
      `Subagent continuation has no session file: ${path.basename(dir)}`,
    );
  }

  const invocations = (await readdir(dir))
    .map((entry) => PROMPT_FILE_PATTERN.exec(entry)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number)
    .filter((value) => Number.isSafeInteger(value) && value > 0);

  if (invocations.length === 0) {
    throw new SubagentContinuationError(
      `Subagent continuation has no invocations: ${path.basename(dir)}`,
    );
  }

  return Math.max(...invocations) + 1;
}

function assertContinuationId(value: string): void {
  if (!CONTINUATION_ID_PATTERN.test(value)) {
    throw new SubagentContinuationError(
      `Invalid subagent continuation ID: "${value}"`,
    );
  }
}

/** Pi's exact session-file timestamp stem: ISO with `:`/`.` → `-`. */
export function sessionStem(iso: string): string {
  return iso.replaceAll(/[:.]/gu, "-");
}

/**
 * Per-subagent scratch dir under the shared Agency temp root, holding control
 * sockets and stderr captures keyed by run id. These are runtime-only, and a
 * metacharacter-free temp path keeps the launch shell's stderr redirect
 * un-escaped.
 */
async function ensureSubagentTempDir(): Promise<string> {
  const dir = path.join(await ensureAgencyTempDirectory(), SUBAGENT_TEMP_DIR);
  await mkdir(dir, {recursive: true, mode: DIR_MODE});
  return dir;
}

function assertPathSegment(name: string, value: string): void {
  if (value === "" || value === "." || value === ".." || /[/\\]/u.test(value)) {
    throw new TypeError(
      `${name} must be a single path segment, got "${value}"`,
    );
  }
}

function assertAbsolutePath(name: string, value: string): void {
  if (!path.isAbsolute(value)) {
    throw new TypeError(`${name} must be an absolute path, got "${value}"`);
  }
}
