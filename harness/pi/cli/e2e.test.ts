// Opt-in, against the built CLI: mise run build && AGENCY_E2E=1 vitest run harness/pi/cli/e2e.test.ts
import {execFile} from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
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
import {
  AGENCY_PI_EXTENSION_ENV,
  agencySessionsRoot,
  slugifyAbsolutePath,
} from "../src/constants.js";
import type {LaunchRef} from "../src/launchers/refs.js";
import {closeLaunch} from "../src/launchers/registry.js";
import {PACKAGE_DIR} from "../src/package-dir.js";

const RUN_E2E = process.env.AGENCY_E2E === "1";

const CLI_PATH = path.join(PACKAGE_DIR, "dist/cli.mjs");
const MODEL_ID = "opencode-go/deepseek-v4.1-flash";
const SMOKE_FILE_SENTINEL = "AGENCY_CLI_E2E_SENTINEL_3b91d4";
const UNRUN_TASK_SENTINEL = "AGENCY_CLI_E2E_UNRUN_7c2e05";
const TEST_TIMEOUT_MS = 360_000;
const WAIT_TIMEOUT_MS = 180_000;
const POLL_INTERVAL_MS = 250;
// The agent lives in a scratch project, and Pi asks before trusting a project
// by default, so every call that loads the agent approves it.
const APPROVE_PROJECT = ["--approve"];
// Runs the workspace's Pi version, not the one installed on this machine.
const WORKSPACE_PATH = `${path.resolve("node_modules/.bin")}${path.delimiter}${process.env.PATH ?? ""}`;

type CliResult = {code: number; stdout: string; stderr: string};

const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  const pending = cleanups.splice(0).toReversed();
  for (const cleanup of pending) {
    await cleanup().catch(() => {});
  }
});

// Drives the real `pi-agency` binary across separate processes: `start`
// detaches with the tab open, later processes inspect, collect, continue,
// and close it, and closing a tab mid-run records the run as aborted.
describe.skipIf(!RUN_E2E)("pi-agency CLI E2E (real Pi)", () => {
  test(
    "runs the start, status, wait, and continue lifecycle across processes",
    async () => {
      const project = await createProject();

      const started = await cli(
        [
          "start",
          project.agentId,
          "--cwd",
          project.cwd,
          "--",
          ...APPROVE_PROJECT,
          "--thinking",
          "high",
        ],
        {
          input: `Do exactly this:
1. Read ./smoke-input.txt with the read tool.
2. Reply with only its verbatim contents.
`,
        },
      );
      expect(started).toMatchObject({code: 0, stderr: ""});
      const id = started.stdout.trim();
      expect(id).toMatch(/^[0-9a-f]{16}$/u);
      project.track(id);

      const live = await statusOf(id);
      expect(["running", "completed"]).toContain(live.state);
      expect(live.record).toMatchObject({
        agentId: project.agentId,
        cwd: project.cwd,
        thinking: "high",
        piArgs: [...APPROVE_PROJECT, "--thinking", "high"],
      });

      const early = await cli([
        "continue",
        id,
        "Too early",
        "--",
        ...APPROVE_PROJECT,
      ]);
      expect(early.code).toBe(1);
      expect(early.stderr).toContain("has not been collected");

      const collected = await waitJson(id);
      expect(collected.code).toBe(0);
      expect(collected.result).toMatchObject({
        status: "completed",
        invocation: 1,
      });
      expect(collected.result.response).toContain(SMOKE_FILE_SENTINEL);
      expect(await openIds(project.cwd)).toEqual([]);

      // The flag after `--` reached Pi, overriding the pool's `low`.
      const session = await readFile(live.record.sessionPath, "utf8");
      expect(session).toContain('"thinkingLevel":"high"');

      const repeated = await waitJson(id);
      expect(repeated.result.response).toBe(collected.result.response);

      const continued = await cli([
        "continue",
        id,
        "Repeat your previous reply exactly. No tools.",
        "--",
        ...APPROVE_PROJECT,
      ]);
      expect(continued).toMatchObject({code: 0, stdout: `${id}\n`});

      const second = await waitJson(id);
      expect(second.result).toMatchObject({status: "completed", invocation: 2});
      expect(second.result.response).toContain(SMOKE_FILE_SENTINEL);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "records a subagent whose tab was closed mid-run as aborted",
    async () => {
      const project = await createProject();

      const started = await cli([
        "start",
        project.agentId,
        "--cwd",
        project.cwd,
        "Use bash to run exactly: sleep 60. Then reply DONE.",
        "--",
        ...APPROVE_PROJECT,
      ]);
      expect(started.code).toBe(0);
      const id = started.stdout.trim();
      project.track(id);

      const running = await waitFor(async () => {
        const status = await statusOf(id);
        return status.state === "running" && status.status.toolCalls > 0
          ? status
          : undefined;
      }, "the subagent to start its bash call");

      await closeLaunch(running.record.launch);

      await waitFor(async () => {
        const status = await statusOf(id);
        return status.state === "aborted" ? status : undefined;
      }, "the closed subagent to read as aborted");

      const collected = await waitJson(id);
      expect(collected.code).toBe(1);
      expect(collected.result).toMatchObject({
        status: "failed",
        reason: "agent_aborted",
      });
      expect(await openIds(project.cwd)).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});

// A child whose Pi loads no Agency stays idle Pi, and must not get its task.
describe.skipIf(!RUN_E2E)("pi-agency CLI E2E without Agency (real Pi)", () => {
  test(
    "fails start and never hands the task to a child without Agency",
    async () => {
      const project = await createProject();
      // Loads like an extension, but is not Agency.
      const notAgency = path.join(path.dirname(project.cwd), "not-agency.mjs");
      await writeFile(notAgency, "export default function () {}\n", "utf8");

      const started = await cli(
        [
          "start",
          project.agentId,
          "--cwd",
          project.cwd,
          `Reply with only ${UNRUN_TASK_SENTINEL}.`,
          "--",
          ...APPROVE_PROJECT,
        ],
        {env: {[AGENCY_PI_EXTENSION_ENV]: notAgency}},
      );
      expect(started.code).toBe(1);
      expect(started.stdout).toBe("");
      expect(started.stderr).toContain("did not start Agency");

      for (const file of await sessionFiles(project.sessionsDir)) {
        expect(await readFile(file, "utf8")).not.toContain(UNRUN_TASK_SENTINEL);
      }
    },
    TEST_TIMEOUT_MS,
  );
});

// ─── Project ───

async function createProject() {
  const tmpRoot = await realpath("/tmp").catch(() => realpath(tmpdir()));
  const root = await mkdtemp(path.join(tmpRoot, "ag-cli-e2e-"));
  const cwd = path.join(root, "p");
  const agentId = `cli-e2e-${process.pid}-${Date.now()}`;
  const agencyDir = path.join(cwd, ".agents", "agency");
  const sessionsDir = path.join(agencySessionsRoot(), slugifyAbsolutePath(cwd));
  const ids: string[] = [];

  // Stop anything still open, then drop the project and its run dirs.
  cleanups.push(async () => {
    if (ids.length > 0) await cli(["stop", ...ids]);
    await rm(sessionsDir, {recursive: true, force: true});
    await rm(root, {recursive: true, force: true});
  });

  const settings = {
    name: "CLI E2E",
    mode: "subagent",
    "pi.models": [{model: MODEL_ID, thinking: "low"}],
    "pi.tools": {include: ["read", "bash"]},
    "pi.skills": {base: "none"},
    "pi.extensions": {base: "none"},
    "pi.env": {
      // Naming PATH here carries the CLI's own into the child's login shell.
      PATH: WORKSPACE_PATH,
    },
  };

  await mkdir(path.join(agencyDir, "agents"), {recursive: true});
  await writeFile(
    path.join(agencyDir, "settings.yaml"),
    stringifyYaml({agents: {[agentId]: settings}}),
    "utf8",
  );
  await writeFile(
    path.join(agencyDir, "agents", `${agentId}.md`),
    "You are a pi-agency CLI E2E smoke-test subagent. Follow the user's prompt exactly.\n",
    "utf8",
  );
  await writeFile(
    path.join(cwd, "smoke-input.txt"),
    `${SMOKE_FILE_SENTINEL}\n`,
    "utf8",
  );

  return {cwd, agentId, sessionsDir, track: (id: string) => ids.push(id)};
}

/** The Pi session files of every run in a project's sessions folder. */
async function sessionFiles(sessionsDir: string): Promise<string[]> {
  const entries = await readdir(sessionsDir, {recursive: true}).catch(() => []);
  return entries
    .filter((entry) => path.basename(entry) === "session.jsonl")
    .map((entry) => path.join(sessionsDir, entry));
}

// ─── CLI ───

function cli(
  args: string[],
  options: {input?: string; env?: Record<string, string>} = {},
) {
  return new Promise<CliResult>((resolve) => {
    const child = execFile(
      CLI_PATH,
      args,
      {
        encoding: "utf8",
        timeout: WAIT_TIMEOUT_MS,
        env: {...process.env, PATH: WORKSPACE_PATH, ...options.env},
      },
      (error, stdout, stderr) => {
        let code = 0;
        if (typeof error?.code === "number") {
          code = error.code;
        } else if (error) {
          code = 1;
        }
        resolve({code, stdout, stderr});
      },
    );
    child.stdin?.end(options.input ?? "");
  });
}

async function statusOf(id: string) {
  const result = await cli(["status", id, "--json"]);
  expect(result.code).toBe(0);
  return JSON.parse(result.stdout) as {
    state: string;
    record: {
      agentId: string;
      cwd: string;
      launch: LaunchRef;
      sessionPath: string;
    };
    status: {toolCalls: number};
  };
}

async function waitJson(id: string) {
  const {code, stdout} = await cli(["wait", id, "--json"]);
  const result = JSON.parse(stdout) as {
    status: string;
    invocation: number;
    response?: string;
  };
  return {code, result};
}

async function openIds(cwd: string): Promise<string[]> {
  const {stdout} = await cli(["list", "--cwd", cwd, "--json"]);
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as {id: string}).id);
}

async function waitFor<T>(
  read: () => Promise<T | undefined>,
  description: string,
): Promise<T> {
  const startedAt = Date.now();

  while (Date.now() - startedAt < WAIT_TIMEOUT_MS) {
    const value = await read();
    if (value !== undefined) return value;
    await sleep(POLL_INTERVAL_MS);
  }

  throw new Error(`Timed out waiting for ${description}`);
}
