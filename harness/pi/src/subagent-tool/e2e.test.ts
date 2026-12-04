// Opt-in: AGENCY_E2E=1 vitest run harness/pi/src/subagent-tool/e2e.test.ts
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {afterEach, describe, expect, test} from "vitest";
import {stringify as stringifyYaml} from "yaml";
import {getAgentDir} from "@earendil-works/pi-coding-agent";
import type {Agent} from "../config.js";
import {selectLauncher} from "../launchers/registry.js";
import {resolveExtensionSelection} from "./extension-selection.js";
import {Subagent} from "./subagent.js";

const RUN_E2E = process.env.AGENCY_E2E === "1";

const AGENCY_EXTENSION_PATH = path.resolve(import.meta.dirname, "../index.ts");
const SMOKE_FILE_SENTINEL = "AGENCY_E2E_SMOKE_FILE_SENTINEL_7f6c2a";
const MODEL_ID = "opencode-go/deepseek-v4.1-flash";
const TEST_TIMEOUT_MS = 240_000;
const WAIT_TIMEOUT_MS = 180_000;
const POLL_INTERVAL_MS = 100;

const subagents: Subagent[] = [];
const tempRoots = new Set<string>();

afterEach(async () => {
  const running = [...subagents];
  subagents.length = 0;
  await Promise.allSettled(running.map((subagent) => subagent.stop()));

  const roots = [...tempRoots];
  tempRoots.clear();
  await Promise.allSettled(
    roots.map((root) => rm(root, {recursive: true, force: true})),
  );
});

// These tests drive the production entrypoint (`Subagent.create`) end to end
// against a real Pi child launched through the caller's multiplexer: launch →
// socket-versus-pane-exit race → live status → terminal result → teardown.
// Failure-reason mapping is covered deterministically by the
// `toSubagentResult` unit tests.
describe.skipIf(!RUN_E2E)("Subagent E2E smoke (real Pi)", () => {
  test("fails startup when the launched process exits before socket readiness", async () => {
    const smoke = await createSmokeProject("completion");
    const physicalLauncher = selectLauncher();

    await expect(
      Subagent.create({
        agent: smoke.agent,
        prompt: "This prompt must not reach a model.",
        cwd: smoke.cwd,
        extensions: await extensionsFor(smoke),
        projectTrusted: false,
        name: smoke.name,
        agencyDir: smoke.agencyDir,
        piAgentDir: smoke.piAgentDir,
        sessionId: smoke.sessionId,
        group: smoke.group,
        launcher: {
          start: (request) =>
            physicalLauncher.start({
              ...request,
              command: {
                cwd: request.command.cwd,
                command: process.execPath,
                argv: ["-e", "process.exit(0)"],
                env: {},
              },
            }),
        },
      }),
    ).rejects.toThrow("Subagent pane exited before binding its control socket");
  }, 15_000);

  test(
    "completes a real subagent and returns its result via Subagent.create",
    async () => {
      const smoke = await createSmokeProject("completion");

      const subagent = await Subagent.create({
        agent: smoke.agent,
        modelTarget: smoke.agent.settings.models[0],
        prompt: completionPrompt(),
        cwd: smoke.cwd,
        extensions: await extensionsFor(smoke),
        projectTrusted: false,
        name: smoke.name,
        agencyDir: smoke.agencyDir,
        piAgentDir: smoke.piAgentDir,
        sessionId: smoke.sessionId,
        group: smoke.group,
        launcher: selectLauncher(),
      });
      subagents.push(subagent);
      tempRoots.add(subagent.details.dir);

      // Live status over the socket while the child is mid tool-call.
      const active = await waitFor(
        async () => {
          const status = await subagent.socket.status({timeoutMs: 5000});
          const running =
            status.agentId === smoke.agent.id &&
            !status.idle &&
            status.toolCalls > 0;
          return running ? status : undefined;
        },
        "control status to report live tool activity",
        {timeoutMs: WAIT_TIMEOUT_MS},
      );
      expect(active.turns).toBeGreaterThan(0);
      expect(active.activity.some((entry) => entry.kind === "tool")).toBe(true);

      // Terminal result via the production API, sourced from end.resultText.
      const {result} = await subagent.waitForResult({
        timeoutMs: WAIT_TIMEOUT_MS,
      });
      expect(result.status).toBe("completed");
      if (result.status !== "completed") {
        throw new Error(`expected a completed result, got "${result.status}"`);
      }
      expect(result.resultText).toContain(SMOKE_FILE_SENTINEL);

      await subagent.stop();
      await subagent.stop();
      await expect(subagent.socket.status()).rejects.toThrow(
        "Control socket client is closed",
      );
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "continues a completed subagent in the same Pi session",
    async () => {
      const smoke = await createSmokeProject("continuation");
      const memory = `continuation-memory-${process.pid}-${Date.now()}`;

      const first = await Subagent.create({
        agent: smoke.agent,
        modelTarget: smoke.agent.settings.models[0],
        prompt: `Remember this exact value for a follow-up turn: ${memory}\nReply with only: remembered`,
        cwd: smoke.cwd,
        extensions: await extensionsFor(smoke),
        projectTrusted: false,
        name: smoke.name,
        agencyDir: smoke.agencyDir,
        piAgentDir: smoke.piAgentDir,
        sessionId: smoke.sessionId,
        group: smoke.group,
        launcher: selectLauncher(),
      });
      subagents.push(first);
      tempRoots.add(first.details.dir);

      const {result: firstResult} = await first.waitForResult({
        timeoutMs: WAIT_TIMEOUT_MS,
      });
      expect(firstResult.status).toBe("completed");
      await first.stop();

      const second = await Subagent.create({
        agent: smoke.agent,
        prompt:
          "Reply with only the exact value I asked you to remember in the previous turn.",
        continuationId: first.details.continuationId,
        cwd: smoke.cwd,
        extensions: await extensionsFor(smoke),
        projectTrusted: false,
        name: smoke.name,
        agencyDir: smoke.agencyDir,
        piAgentDir: smoke.piAgentDir,
        sessionId: smoke.sessionId,
        group: smoke.group,
        launcher: selectLauncher(),
      });
      subagents.push(second);

      const {result: secondResult} = await second.waitForResult({
        timeoutMs: WAIT_TIMEOUT_MS,
      });
      expect(secondResult).toMatchObject({
        status: "completed",
        resultText: expect.stringContaining(memory),
      });
      expect(second.details).toMatchObject({
        continuationId: first.details.continuationId,
        invocation: 2,
        sessionPath: first.details.sessionPath,
      });
      await expect(
        readFile(path.join(first.details.dir, "prompt-1.md"), "utf8"),
      ).resolves.toContain(memory);
      await expect(
        readFile(path.join(first.details.dir, "prompt-2.md"), "utf8"),
      ).resolves.toContain("previous turn");
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "aborts a running real subagent over the control socket",
    async () => {
      const smoke = await createSmokeProject("abort");

      const subagent = await Subagent.create({
        agent: smoke.agent,
        modelTarget: smoke.agent.settings.models[0],
        prompt: abortPrompt(),
        cwd: smoke.cwd,
        extensions: await extensionsFor(smoke),
        projectTrusted: false,
        name: smoke.name,
        agencyDir: smoke.agencyDir,
        piAgentDir: smoke.piAgentDir,
        sessionId: smoke.sessionId,
        group: smoke.group,
        launcher: selectLauncher(),
      });
      subagents.push(subagent);
      tempRoots.add(subagent.details.dir);

      // Wait until the child is mid tool-call (the long sleep).
      await waitFor(
        async () => {
          const status = await subagent.socket.status({timeoutMs: 5000});
          const running =
            status.agentId === smoke.agent.id &&
            !status.idle &&
            status.activity.some((entry) => entry.kind === "tool");
          return running ? true : undefined;
        },
        "control status to report the running abort agent",
        {timeoutMs: WAIT_TIMEOUT_MS},
      );

      await subagent.socket.abort({timeoutMs: 5000});

      const {result} = await subagent.waitForResult({
        timeoutMs: WAIT_TIMEOUT_MS,
      });
      expect(result).toMatchObject({
        status: "failed",
        reason: "agent_aborted",
      });
    },
    TEST_TIMEOUT_MS,
  );
});

type SmokeProject = {
  cwd: string;
  agent: Agent;
  name: string;
  agencyDir: string;
  piAgentDir: string;
  sessionId: string;
  group: string;
};

async function createSmokeProject(
  kind: "completion" | "continuation" | "abort",
): Promise<SmokeProject> {
  const tmpRoot = await shortTempRoot();
  const root = await mkdtemp(path.join(tmpRoot, "ag-e2e-"));
  tempRoots.add(root);

  const cwd = path.join(root, "p");
  // The agent exists only in this scratch global folder, so the child resolves
  // it only when the parent passes the folder on.
  const agencyDir = path.join(root, "agency");
  const agentsPath = path.join(agencyDir, "agents");
  const smokeFilePath = path.join(cwd, "smoke-input.txt");
  const agentId = `e2e-${kind}-${process.pid}-${Date.now()}`;
  const agentPath = path.join(agentsPath, `${agentId}.md`);
  const name = `agency-e2e-${kind}-${process.pid}-${Date.now()}`;
  const sessionId = `e2e-session-${kind}-${process.pid}-${Date.now()}`;
  const group = `e2e-group-${kind}-${process.pid}-${Date.now()}`;

  const agent: Agent = {
    id: agentId,
    path: agentPath,
    scope: "global",
    settings: {
      name: "E2E Smoke",
      mode: "subagent",
      models: [{model: MODEL_ID, thinking: "high", env: {}}],
      variants: {},
      tools: {include: ["read", "bash"]},
      skills: {base: "none"},
      extensions: {
        base: "none",
        include: [path.join(cwd, "excluded.ts")],
        exclude: [path.join(cwd, "excluded.ts")],
      },
      flags: [],
      env: {
        AGENCY_SMOKE: "1",
        // Exercise the workspace's Pi version after login-shell initialization.
        PATH: `${path.resolve("node_modules/.bin")}${path.delimiter}${process.env.PATH ?? ""}`,
      },
      metadata: {},
    },
    promptTemplate:
      "You are an Agency E2E smoke-test subagent. Follow the user's prompt exactly.\n",
  };

  await mkdir(agentsPath, {recursive: true});
  await mkdir(cwd, {recursive: true});
  await writeFile(
    path.join(cwd, "excluded.ts"),
    "throw new Error('Excluded extension executed');\n",
  );
  await writeFile(smokeFilePath, `${SMOKE_FILE_SENTINEL}\n`, "utf8");
  await writeFile(agentPath, agent.promptTemplate, "utf8");
  const {settings} = agent;
  await writeFile(
    path.join(agencyDir, "settings.yaml"),
    stringifyYaml({
      agents: {
        [agentId]: {
          name: settings.name,
          mode: settings.mode,
          "pi.models": settings.models,
          "pi.tools": settings.tools,
          "pi.skills": settings.skills,
          "pi.extensions": settings.extensions,
          "pi.env": settings.env,
        },
      },
    }),
    "utf8",
  );

  return {
    cwd,
    name,
    agencyDir,
    piAgentDir: path.resolve(getAgentDir()),
    sessionId,
    group,
    agent,
  } satisfies SmokeProject;
}

async function shortTempRoot(): Promise<string> {
  return realpath("/tmp").catch(() => realpath(tmpdir()));
}

function completionPrompt(): string {
  // The leading lines guard that prompt-file content is treated as literal
  // text, not re-parsed as Pi file refs (@) or flags (-).
  return `@README.md
-na
--this-must-remain-literal-prompt-text

You are running an Agency subagent completion smoke test.

Do exactly this:
1. Read ./smoke-input.txt with the read tool.
2. Use bash to run: sleep 3
3. Reply with only the verbatim contents of ./smoke-input.txt.
`;
}

function abortPrompt(): string {
  return `You are running an Agency subagent abort smoke test.

Use bash to run exactly: sleep 30

Do not respond until the sleep completes.
`;
}

async function waitFor<T>(
  read: () => Promise<T | undefined> | T | undefined,
  description: string,
  options: {timeoutMs: number; intervalMs?: number},
): Promise<T> {
  const startedAt = Date.now();
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;

  while (Date.now() - startedAt < options.timeoutMs) {
    const value = await read();
    if (value !== undefined) return value;
    await sleep(intervalMs);
  }

  throw new Error(
    `Timed out waiting for ${description} after ${options.timeoutMs}ms`,
  );
}

function extensionsFor(smoke: {cwd: string; agent: Agent}) {
  return resolveExtensionSelection({
    cwd: smoke.cwd,
    agencyExtensionPath: AGENCY_EXTENSION_PATH,
    selection: smoke.agent.settings.extensions,
    flags: smoke.agent.settings.flags,
    projectTrusted: false,
  });
}
