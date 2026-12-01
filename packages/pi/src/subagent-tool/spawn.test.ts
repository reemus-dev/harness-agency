import {chmod, readFile, rm, stat, writeFile} from "node:fs/promises";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import type {Agent} from "@reemus/harness-agency-core";
import {
  AGENCY_AGENT_ID_ENV,
  AGENCY_CONTROL_SOCKET_ENV,
  AGENCY_END_FILE_ENV,
  AGENCY_PARENT_SESSION_ID_ENV,
  AGENCY_SUBAGENT_ID_ENV,
  agencySessionsRoot,
} from "../constants.js";
import {
  parsePiArgs,
  type PreparedSubagentSpawn,
  prepareSubagentSpawn,
  sessionStem,
  slugifyCwd,
  SubagentPreparationError,
  type SubagentSpawnCommand,
  type SubagentSpawnDetails,
  type SubagentSpawnParams,
} from "./spawn.js";

const ROOT = "/tmp/agency-project";
const CWD = path.join(ROOT, "workspace");
const HOMEDIR = "/tmp/agency-home";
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
type SpawnInput = Omit<SubagentSpawnParams, "homedir" | "sessionId" | "group"> &
  Partial<Pick<SubagentSpawnParams, "homedir" | "sessionId" | "group">>;

afterEach(async () => {
  const dirs = [...runDirs];
  runDirs.clear();
  await Promise.allSettled([
    ...dirs.map((dir) => rm(dir, {recursive: true, force: true})),
    rm(HOMEDIR, {recursive: true, force: true}),
  ]);
});

describe("prepareSubagentSpawn", () => {
  test.each(["all", "default"] as const)(
    "adds explicit paths to %s discovery without disabling it",
    async (base) => {
      const {command} = await prepareSpawn({
        agent: agent({extensions: {base, include: ["./extra.ts"]}}),
        prompt: "Run",
        cwd: CWD,
        agencyExtensionPath: AGENCY_EXTENSION_PATH,
      });
      expect(command.command).toBe("pi");
      expect(command.argv.slice(0, 4)).toEqual([
        "-e",
        AGENCY_EXTENSION_PATH,
        "-e",
        "./extra.ts",
      ]);
      expect(command.argv).not.toContain("--no-extensions");
    },
  );

  test("resolves exclusions before preparing a direct Pi launch", async () => {
    const {command, details} = await prepareSpawn({
      agent: agent({
        extensions: {base: "none", exclude: ["./unwanted.ts"]},
        flags: ["--no-approve"],
      }),
      prompt: "Run",
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });
    expect(command.command).toBe("pi");
    expect(command.argv).toEqual([
      "--no-extensions",
      "-e",
      AGENCY_EXTENSION_PATH,
      "--session",
      details.sessionPath,
      "--no-approve",
      "--no-approve",
      `@${details.promptPath}`,
    ]);
  });

  test.each(["-e", "--extension", "--no-extensions", "-ne"])(
    "rejects conflicting extension flag %s",
    async (flag) => {
      await expect(
        prepareSpawn({
          agent: agent({extensions: {base: "none"}, flags: [flag]}),
          prompt: "Run",
          cwd: CWD,
          agencyExtensionPath: AGENCY_EXTENSION_PATH,
        }),
      ).rejects.toThrow("Configure child extensions through extensions");
    },
  );
  test("uses default extension discovery for default extension mode", async () => {
    const prompt = "Find the parser";
    const prepared = await prepareSpawn({
      agent: agent({extensions: {base: "default"}}),
      prompt,
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });
    const {command, details} = prepared;

    expect(command).toMatchObject({
      command: "pi",
      cwd: CWD,
    });
    expect(command.argv).toEqual([
      "--session",
      details.sessionPath,
      `@${details.promptPath}`,
    ]);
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
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });

    expect(command.argv).toEqual([
      "--session",
      details.sessionPath,
      "--model",
      "opencode-go/deepseek-v4-flash",
      "--thinking",
      "high",
      `@${details.promptPath}`,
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
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });
    const second = await prepareSpawn({
      agent: baseAgent,
      prompt: secondPrompt,
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });

    expect(first.command.argv).toContain(`@${first.details.promptPath}`);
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
    const tempSubdir = `${path.sep}pi-agency${path.sep}subagents${path.sep}`;
    expect(first.details.controlSocketPath).toContain(tempSubdir);
    expect(first.details.stderrLogPath).toContain(tempSubdir);

    // Data dir remains the durable project → parent session → continuation store.
    const expectedDir = path.join(
      agencySessionsRoot(HOMEDIR),
      slugifyCwd(CWD),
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
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });
    expect(first.command.argv).toEqual([
      "--session",
      first.details.sessionPath,
      "--model",
      "provider/original",
      "--thinking",
      "high",
      ...flags,
      `@${first.details.promptPath}`,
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
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });

    expect(second.command.argv).toEqual([
      "--session",
      second.details.sessionPath,
      ...flags,
      `@${second.details.promptPath}`,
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
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });
    await writeFile(first.details.sessionPath, "{}\n", "utf8");
    await writeFile(path.join(first.details.dir, "prompt-4.md"), "old", "utf8");

    const continued = await prepareSpawn({
      agent: baseAgent,
      prompt: "Fifth prompt",
      continuationId: first.details.continuationId,
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });

    expect(continued.details.invocation).toBe(5);
    expect(path.basename(continued.details.promptPath)).toBe("prompt-5.md");
  });

  test("preserves allocated identity when writing a continued prompt fails", async () => {
    const first = await prepareSpawn({
      agent: baseAgent,
      prompt: "First prompt",
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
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
          agencyExtensionPath: AGENCY_EXTENSION_PATH,
          homedir: HOMEDIR,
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
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    };

    await expect(
      prepareSubagentSpawn({
        ...input,
        continuationId: "../outside",
        homedir: HOMEDIR,
        sessionId: SESSION_ID,
        group: GROUP,
      }),
    ).rejects.toThrow("Invalid subagent continuation ID");

    await expect(
      prepareSubagentSpawn({
        ...input,
        continuationId: "0123456789abcdef",
        homedir: HOMEDIR,
        sessionId: SESSION_ID,
        group: GROUP,
      }),
    ).rejects.toThrow("Subagent continuation not found");
  });

  test("disables discovery and loads Agency first for empty explicit extension mode", async () => {
    const prompt = "Run isolated";
    const {command, details} = await prepareSpawn({
      agent: agent({extensions: {base: "none"}}),
      prompt,
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });

    expect(command.argv).toEqual([
      "--no-extensions",
      "-e",
      AGENCY_EXTENSION_PATH,
      "--session",
      details.sessionPath,
      `@${details.promptPath}`,
    ]);
  });

  test("passes extension selectors through and omits duplicate Agency paths", async () => {
    const absoluteExtension = path.join(ROOT, "extensions", "permissions.ts");
    const relativeExtension = "./extensions/tools.ts";
    const prompt = "Use extra extensions";
    const {command, details} = await prepareSpawn({
      agent: agent({
        extensions: {
          base: "none",
          include: [
            relativeExtension,
            absoluteExtension,
            AGENCY_EXTENSION_PATH,
            relativeExtension,
          ],
        },
      }),
      prompt,
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });

    expect(command.argv).toEqual([
      "--no-extensions",
      "-e",
      AGENCY_EXTENSION_PATH,
      "-e",
      relativeExtension,
      "-e",
      absoluteExtension,
      "--session",
      details.sessionPath,
      `@${details.promptPath}`,
    ]);
  });

  test("target env overrides base env and Agency env overrides both", async () => {
    const {command, details} = await prepareSpawn({
      agent: agent({
        env: {
          AGENCY_CONTROL_SOCKET: "agent.sock",
          AGENCY_PARENT_SESSION_ID: "base-parent",
          AGENCY_SUBAGENT_ID: "base",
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
          SCOUT_DEPTH: "3",
        },
      },
      prompt: "Check env",
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });

    expect(command.env).toEqual({
      SCOUT_DEPTH: "3",
      [AGENCY_SUBAGENT_ID_ENV]: "scout",
      [AGENCY_PARENT_SESSION_ID_ENV]: SESSION_ID,
      [AGENCY_CONTROL_SOCKET_ENV]: details.controlSocketPath,
      [AGENCY_END_FILE_ENV]: details.endFilePath,
    });
  });

  test("caller env replaces declared non-Agency keys for one invocation", async () => {
    const {command, details} = await prepareSpawn({
      agent: agent({
        env: {
          PERMISSION_MODE: "ask",
          BASE_ONLY: "base",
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
        [AGENCY_AGENT_ID_ENV]: "caller-agent",
        [AGENCY_CONTROL_SOCKET_ENV]: "caller.sock",
      },
      prompt: "Check caller env",
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });

    expect(command.env).toEqual({
      PERMISSION_MODE: "caller",
      TARGET_ONLY: "caller",
      BASE_ONLY: "base",
      [AGENCY_AGENT_ID_ENV]: "base-agent",
      [AGENCY_SUBAGENT_ID_ENV]: "scout",
      [AGENCY_PARENT_SESSION_ID_ENV]: SESSION_ID,
      [AGENCY_CONTROL_SOCKET_ENV]: details.controlSocketPath,
      [AGENCY_END_FILE_ENV]: details.endFilePath,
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
    const {command, details} = await prepareSpawn({
      agent: agent({flags: ["--thinking", "high"]}),
      modelTarget: {model: "provider/model", thinking: "high", env: {}},
      piArgs,
      prompt: "Override runtime",
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });

    expect(command.argv.slice(-piArgs.length - 1)).toEqual([
      ...piArgs,
      `@${details.promptPath}`,
    ]);
  });

  test.each([
    [["--session", "other.jsonl"], "Agency controls --session"],
    [["--mode", "json", "-p"], "Agency controls --mode, --print"],
    [["extra prompt"], "Prompt arguments are not accepted"],
    [["--thinking", "bogus"], 'Invalid thinking level "bogus"'],
  ])("rejects Pi flags %j", (piArgs, message) => {
    expect(() => parsePiArgs(piArgs)).toThrow(message);
  });

  test("keeps agent flags before final prompt file", async () => {
    const prompt = "Final prompt";
    const {command, details} = await prepareSpawn({
      agent: agent({flags: ["--model", "openai/gpt-5", "--no-skills"]}),
      prompt,
      cwd: CWD,
      agencyExtensionPath: AGENCY_EXTENSION_PATH,
    });

    expect(command.command).toBe("pi");
    expect(command.argv).toEqual([
      "--session",
      details.sessionPath,
      "--model",
      "openai/gpt-5",
      "--no-skills",
      `@${details.promptPath}`,
    ]);
    expect(Array.isArray(command.argv)).toBe(true);
  });

  test.each([
    ["cwd", "relative-cwd"],
    ["agencyExtensionPath", "relative-extension.ts"],
  ] as const)("rejects relative %s", async (field, value) => {
    await expect(
      prepareSubagentSpawn({
        agent: baseAgent,
        prompt: "Invalid path",
        cwd: CWD,
        agencyExtensionPath: AGENCY_EXTENSION_PATH,
        homedir: HOMEDIR,
        sessionId: SESSION_ID,
        group: GROUP,
        [field]: value,
      }),
    ).rejects.toThrow(`${field} must be an absolute path`);
  });
});

async function prepareSpawn(input: SpawnInput): Promise<PreparedSubagentSpawn> {
  const prepared = await prepareSubagentSpawn({
    homedir: HOMEDIR,
    sessionId: SESSION_ID,
    group: GROUP,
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
  expect(promptFilePath(command)).toBe(details.promptPath);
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

function promptFilePath(command: SubagentSpawnCommand): string {
  const promptArg = command.argv.at(-1);
  if (!promptArg?.startsWith("@")) {
    throw new TypeError(
      "Expected final argv item to be a prompt file reference",
    );
  }
  return promptArg.slice(1);
}

function agent(settings: Partial<Agent["settings"]>): Agent {
  return {
    ...baseAgent,
    settings: {...baseAgent.settings, ...settings},
  };
}
