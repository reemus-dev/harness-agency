import {chmod, readFile, rm, stat, writeFile} from "node:fs/promises";
import path from "node:path";
import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";
import {AGENCY_DIR_ENV} from "@reemus/harness-agency-core";
import type {Agent} from "../config.js";
import {
  AGENCY_AGENT_ID_ENV,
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
import {
  type PreparedSubagentSpawn,
  prepareSubagentSpawn,
  sessionStem,
  SubagentPreparationError,
  type SubagentSpawnDetails,
  type SubagentSpawnParams,
} from "./spawn.js";

const ROOT = "/tmp/agency-project";
const CWD = path.join(ROOT, "workspace");
const AGENCY_DIR = "/tmp/agency-home";
const PI_AGENT_DIR = "/tmp/pi-agent";
const SESSION_ID = "019e5dc6-a64b-7580-b3cd-97f209036fb1";
const SESSION_TIMESTAMP = "2026-05-25T06:16:00.332Z";
const GROUP = `${sessionStem(SESSION_TIMESTAMP)}_${SESSION_ID}`;
const AGENCY_EXTENSION_PATH = path.join(
  ROOT,
  "extensions",
  "agency",
  "src",
  "index.ts",
);

const runDirs = new Set<string>();

const baseAgent: Agent = {
  id: "scout",
  path: path.join(ROOT, ".agents", "agency", "agents", "scout.md"),
  scope: "project",
  settings: {
    mode: "subagent",
    models: [{model: "default", thinking: "default", env: {}}],
    variants: {},
    extensions: {base: "default"},
    flags: [],
    env: {},
    metadata: {},
  },
  promptTemplate: "Scout the codebase",
};

/**
 * Caller-supplied spawn params with the session/home fields optional. The
 * helper fills them with stable test defaults.
 */
type SpawnDefaults =
  | "agencyDir"
  | "piAgentDir"
  | "sessionId"
  | "group"
  | "extensions"
  | "projectTrusted";
type SpawnInput = Omit<SubagentSpawnParams, SpawnDefaults> &
  Partial<Pick<SubagentSpawnParams, SpawnDefaults>>;

// A session that runs Agency from source passes it on, which these tests leave
// out.
beforeEach(() => {
  vi.stubEnv(AGENCY_PI_EXTENSION_ENV, "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  const dirs = [...runDirs];
  runDirs.clear();
  await Promise.allSettled([
    ...dirs.map((dir) => rm(dir, {recursive: true, force: true})),
    rm(AGENCY_DIR, {recursive: true, force: true}),
  ]);
});

describe("prepareSubagentSpawn", () => {
  test("puts the extension arguments and their trust flag ahead of the agent's flags", async () => {
    const {command, details} = await prepareSpawn({
      agent: agent({flags: ["--no-skills"]}),
      extensions: {
        argv: ["--no-extensions", "-e", AGENCY_EXTENSION_PATH],
        trustFlag: "--no-approve",
      },
      prompt: "Run",
      cwd: CWD,
    });
    expect(command.command).toBe("pi");
    expect(command.argv).toEqual([
      "--no-extensions",
      "-e",
      AGENCY_EXTENSION_PATH,
      "--session",
      details.sessionPath,
      "--no-approve",
      "--no-skills",
    ]);
  });

  test("uses default extension discovery for default extension mode", async () => {
    const prompt = "Find the parser";
    const prepared = await prepareSpawn({
      agent: agent({extensions: {base: "default"}}),
      prompt,
      cwd: CWD,
    });
    const {command, details} = prepared;

    expect(command).toMatchObject({
      command: "pi",
      cwd: CWD,
    });
    expect(command.argv).toEqual(["--session", details.sessionPath]);
    expect(command.env).toMatchObject({
      [AGENCY_SUBAGENT_ID_ENV]: "scout",
      [AGENCY_PARENT_SESSION_ID_ENV]: SESSION_ID,
    });
    await expectRun(prepared, prompt);
  });

  test("passes explicit model and thinking as Pi startup flags", async () => {
    const prompt = "Use configured runtime";
    const {command, details} = await prepareSpawn({
      agent: baseAgent,
      modelTarget: {
        model: "opencode-go/deepseek-v4-flash",
        thinking: "high",
        env: {},
      },
      prompt,
      cwd: CWD,
    });

    expect(command.argv).toEqual([
      "--session",
      details.sessionPath,
      "--model",
      "opencode-go/deepseek-v4-flash",
      "--thinking",
      "high",
    ]);
    await expectRun({command, details}, prompt);
  });

  test("allocates a fresh continuation with invocation one", async () => {
    const firstPrompt = "@README.md\n--keep this literal\n-na";
    const secondPrompt = "Another prompt";
    const first = await prepareSpawn({
      agent: baseAgent,
      prompt: firstPrompt,
      cwd: CWD,
    });
    const second = await prepareSpawn({
      agent: baseAgent,
      prompt: secondPrompt,
      cwd: CWD,
    });

    expect(first.command.argv).not.toContain(firstPrompt);
    expect(first.details.dir).not.toBe(second.details.dir);
    expect(first.details.continuationId).toMatch(/^[0-9a-f]{16}$/u);
    expect(path.basename(first.details.dir)).toBe(first.details.continuationId);
    expect(first.details.invocation).toBe(1);
    expect(path.basename(first.details.promptPath)).toBe("prompt-1.md");
    expect(path.basename(first.details.sessionPath)).toBe("session.jsonl");
    expect(path.basename(first.details.controlSocketPath)).toBe(
      `${first.details.continuationId}-1.sock`,
    );
    expect(path.basename(first.details.stderrLogPath)).toBe(
      `${first.details.continuationId}-1.log`,
    );
    expect(path.dirname(first.details.promptPath)).toBe(first.details.dir);
    expect(path.dirname(first.details.sessionPath)).toBe(first.details.dir);

    // Socket + stderr live in the ephemeral temp dir, not the data dir.
    expect(path.dirname(first.details.controlSocketPath)).not.toBe(
      first.details.dir,
    );
    const tempSubdir = path.join(
      await ensureAgencyTempDirectory(),
      "subagents",
    );
    expect(first.details.controlSocketPath).toContain(tempSubdir);
    expect(first.details.stderrLogPath).toContain(tempSubdir);

    // Data dir remains the durable project → parent session → continuation store.
    const expectedDir = path.join(
      agencySessionsRoot(AGENCY_DIR),
      slugifyAbsolutePath(CWD),
      GROUP,
      first.details.continuationId,
    );
    expect(first.details.dir).toBe(expectedDir);

    await expectRun(first, firstPrompt);
    await expectRun(second, secondPrompt);
  });

  test("continues with tool exclusions, the selected target env and Pi session state", async () => {
    const flags = ["--exclude-tools", "codemode,tool_search"];
    const first = await prepareSpawn({
      agent: agent({
        flags,
        env: {BASE_ENV: "first", PERMISSION_MODE: "ask"},
      }),
      modelTarget: {
        model: "provider/original",
        thinking: "high",
        env: {PERMISSION_MODE: "allow", TARGET_ONLY: "selected"},
      },
      prompt: "First prompt",
      cwd: CWD,
    });
    expect(first.command.argv).toEqual([
      "--session",
      first.details.sessionPath,
      "--model",
      "provider/original",
      "--thinking",
      "high",
      ...flags,
    ]);
    await writeFile(first.details.sessionPath, "{}\n", "utf8");

    const statePath = path.join(first.details.dir, "state.json");
    await expect(readFile(statePath, "utf8")).resolves.toBe(
      `${JSON.stringify(
        {
          env: {PERMISSION_MODE: "allow", TARGET_ONLY: "selected"},
        },
        null,
        2,
      )}\n`,
    );
    expect((await stat(statePath)).mode & 0o077).toBe(0);

    const second = await prepareSpawn({
      agent: agent({
        models: [
          {model: "provider/changed", thinking: "max", env: {}},
          {model: "provider/also-changed", thinking: "high", env: {}},
        ],
        flags,
        env: {BASE_ENV: "second", PERMISSION_MODE: "deny"},
      }),
      modelTarget: {
        model: "provider/ignored",
        thinking: "max",
        env: {CURRENT_TARGET: "ignored", PERMISSION_MODE: "deny"},
      },
      prompt: "Second prompt",
      continuationId: first.details.continuationId,
      cwd: CWD,
    });

    expect(second.command.argv).toEqual([
      "--session",
      second.details.sessionPath,
      ...flags,
    ]);
    expect(second.command.env).toMatchObject({
      BASE_ENV: "second",
      PERMISSION_MODE: "allow",
      TARGET_ONLY: "selected",
    });
    expect(second.command.env).not.toHaveProperty("CURRENT_TARGET");
    expect(second.details).toMatchObject({
      continuationId: first.details.continuationId,
      invocation: 2,
      dir: first.details.dir,
      sessionPath: first.details.sessionPath,
    });
    expect(path.basename(second.details.promptPath)).toBe("prompt-2.md");
    expect(path.basename(second.details.controlSocketPath)).toBe(
      `${first.details.continuationId}-2.sock`,
    );
    await expectRun(second, "Second prompt");
  });

  test("continues after the highest numbered prompt without filling gaps", async () => {
    const first = await prepareSpawn({
      agent: baseAgent,
      prompt: "First prompt",
      cwd: CWD,
    });
    await writeFile(first.details.sessionPath, "{}\n", "utf8");
    await writeFile(path.join(first.details.dir, "prompt-4.md"), "old", "utf8");

    const continued = await prepareSpawn({
      agent: baseAgent,
      prompt: "Fifth prompt",
      continuationId: first.details.continuationId,
      cwd: CWD,
    });

    expect(continued.details.invocation).toBe(5);
    expect(path.basename(continued.details.promptPath)).toBe("prompt-5.md");
  });

  test("preserves allocated identity when writing a continued prompt fails", async () => {
    const first = await prepareSpawn({
      agent: baseAgent,
      prompt: "First prompt",
      cwd: CWD,
    });
    await writeFile(first.details.sessionPath, "{}\n", "utf8");
    await chmod(first.details.dir, 0o500);

    try {
      await expect(
        prepareSubagentSpawn({
          agent: baseAgent,
          prompt: "Second prompt",
          continuationId: first.details.continuationId,
          cwd: CWD,
          extensions: {argv: []},
          projectTrusted: false,
          agencyDir: AGENCY_DIR,
          piAgentDir: PI_AGENT_DIR,
          sessionId: SESSION_ID,
          group: GROUP,
        }),
      ).rejects.toMatchObject({
        name: SubagentPreparationError.name,
        details: {
          continuationId: first.details.continuationId,
          invocation: 2,
        },
      });
    } finally {
      await chmod(first.details.dir, 0o700);
    }
  });

  test("rejects invalid and unavailable continuation ids", async () => {
    const input = {
      agent: baseAgent,
      prompt: "Continue",
      cwd: CWD,
      extensions: {argv: []},
      projectTrusted: false,
    };

    await expect(
      prepareSubagentSpawn({
        ...input,
        continuationId: "../outside",
        agencyDir: AGENCY_DIR,
        piAgentDir: PI_AGENT_DIR,
        sessionId: SESSION_ID,
        group: GROUP,
      }),
    ).rejects.toThrow("Invalid subagent continuation ID");

    await expect(
      prepareSubagentSpawn({
        ...input,
        continuationId: "0123456789abcdef",
        agencyDir: AGENCY_DIR,
        piAgentDir: PI_AGENT_DIR,
        sessionId: SESSION_ID,
        group: GROUP,
      }),
    ).rejects.toThrow("Subagent continuation not found");
  });

  test("target env overrides base env and launch env overrides both", async () => {
    const {command, details} = await prepareSpawn({
      agent: agent({
        env: {
          AGENCY_CONTROL_SOCKET: "agent.sock",
          AGENCY_PARENT_SESSION_ID: "base-parent",
          AGENCY_SUBAGENT_ID: "base",
          PI_CODING_AGENT_DIR: "/base/pi",
          SCOUT_DEPTH: "2",
        },
      }),
      modelTarget: {
        model: "provider/model",
        thinking: "high",
        env: {
          AGENCY_CONTROL_SOCKET: "target.sock",
          AGENCY_PARENT_SESSION_ID: "target-parent",
          AGENCY_SUBAGENT_ID: "target",
          OSC7577_TOKEN: "target-token",
          SCOUT_DEPTH: "3",
        },
      },
      prompt: "Check env",
      cwd: CWD,
    });

    expect(command.env).toEqual({
      SCOUT_DEPTH: "3",
      PI_CODING_AGENT_DIR: PI_AGENT_DIR,
      OSC7577_TOKEN: "",
      [AGENCY_DIR_ENV]: AGENCY_DIR,
      [AGENCY_SUBAGENT_ID_ENV]: "scout",
      [AGENCY_PARENT_SESSION_ID_ENV]: SESSION_ID,
      [AGENCY_CONTROL_SOCKET_ENV]: details.controlSocketPath,
      [AGENCY_END_FILE_ENV]: details.endFilePath,
      [AGENCY_PROJECT_TRUST_ENV]: projectTrustEnv(CWD, false),
    });
  });

  test("caller env replaces declared non-Agency keys for one invocation", async () => {
    const {command, details} = await prepareSpawn({
      agent: agent({
        env: {
          PERMISSION_MODE: "ask",
          BASE_ONLY: "base",
          PI_CODING_AGENT_DIR: "/base/pi",
          [AGENCY_AGENT_ID_ENV]: "base-agent",
        },
      }),
      modelTarget: {
        model: "provider/model",
        thinking: "high",
        env: {PERMISSION_MODE: "allow", TARGET_ONLY: "target"},
      },
      callerEnv: {
        PERMISSION_MODE: "caller",
        TARGET_ONLY: "caller",
        UNDECLARED: "caller",
        PI_CODING_AGENT_DIR: "/caller/pi",
        OSC7577_TOKEN: "caller-token",
        [AGENCY_AGENT_ID_ENV]: "caller-agent",
        [AGENCY_CONTROL_SOCKET_ENV]: "caller.sock",
      },
      prompt: "Check caller env",
      cwd: CWD,
    });

    expect(command.env).toEqual({
      PERMISSION_MODE: "caller",
      TARGET_ONLY: "caller",
      BASE_ONLY: "base",
      PI_CODING_AGENT_DIR: PI_AGENT_DIR,
      OSC7577_TOKEN: "",
      [AGENCY_AGENT_ID_ENV]: "base-agent",
      [AGENCY_DIR_ENV]: AGENCY_DIR,
      [AGENCY_SUBAGENT_ID_ENV]: "scout",
      [AGENCY_PARENT_SESSION_ID_ENV]: SESSION_ID,
      [AGENCY_CONTROL_SOCKET_ENV]: details.controlSocketPath,
      [AGENCY_END_FILE_ENV]: details.endFilePath,
      [AGENCY_PROJECT_TRUST_ENV]: projectTrustEnv(CWD, false),
    });

    // Continuations reapply the target env, never the caller's.
    const state: unknown = JSON.parse(
      await readFile(path.join(details.dir, "state.json"), "utf8"),
    );
    expect(state).toEqual({
      env: {PERMISSION_MODE: "allow", TARGET_ONLY: "target"},
    });
  });

  test("appends Pi flags after agent flags so they win", async () => {
    const piArgs = ["--model", "other/model", "--thinking", "low"];
    const {command} = await prepareSpawn({
      agent: agent({flags: ["--thinking", "high"]}),
      modelTarget: {model: "provider/model", thinking: "high", env: {}},
      piArgs,
      prompt: "Override runtime",
      cwd: CWD,
    });

    expect(command.argv.slice(-piArgs.length)).toEqual(piArgs);
  });

  test("places agent flags after the session", async () => {
    const prompt = "Final prompt";
    const {command, details} = await prepareSpawn({
      agent: agent({flags: ["--model", "openai/gpt-5", "--no-skills"]}),
      prompt,
      cwd: CWD,
    });

    expect(command.command).toBe("pi");
    expect(command.argv).toEqual([
      "--session",
      details.sessionPath,
      "--model",
      "openai/gpt-5",
      "--no-skills",
    ]);
    expect(Array.isArray(command.argv)).toBe(true);
  });

  test("rejects a relative cwd", async () => {
    await expect(
      prepareSpawn({
        agent: baseAgent,
        prompt: "Invalid path",
        cwd: "relative-cwd",
      }),
    ).rejects.toThrow("cwd must be an absolute path");
  });
});

async function prepareSpawn(input: SpawnInput): Promise<PreparedSubagentSpawn> {
  const prepared = await prepareSubagentSpawn({
    agencyDir: AGENCY_DIR,
    piAgentDir: PI_AGENT_DIR,
    sessionId: SESSION_ID,
    group: GROUP,
    extensions: {argv: []},
    projectTrusted: false,
    ...input,
  });
  runDirs.add(prepared.details.dir);
  return prepared;
}

async function expectRun(
  prepared: PreparedSubagentSpawn,
  prompt: string,
): Promise<void> {
  const {command, details} = prepared;

  expectRunPaths(details);
  // The child's Agency submits the prompt, so Pi's command line never holds it.
  expect(command.argv).not.toContain(`@${details.promptPath}`);
  await expect(readFile(details.promptPath, "utf8")).resolves.toBe(prompt);

  const dirMode = (await stat(details.dir)).mode & 0o777;
  expect(dirMode & 0o077).toBe(0);

  const fileMode = (await stat(details.promptPath)).mode & 0o777;
  expect(fileMode & 0o077).toBe(0);
}

function expectRunPaths(run: SubagentSpawnDetails): void {
  expect(path.isAbsolute(run.dir)).toBe(true);
  expect(path.isAbsolute(run.promptPath)).toBe(true);
  expect(path.isAbsolute(run.sessionPath)).toBe(true);
  expect(path.isAbsolute(run.controlSocketPath)).toBe(true);
  expect(path.isAbsolute(run.stderrLogPath)).toBe(true);
  expect(run.continuationId).toBe(path.basename(run.dir));
  expect(run.invocation).toBeGreaterThan(0);
}

function agent(settings: Partial<Agent["settings"]>): Agent {
  return {
    ...baseAgent,
    settings: {...baseAgent.settings, ...settings},
  };
}
