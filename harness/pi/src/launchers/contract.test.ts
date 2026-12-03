// Runs only in `mise run test:e2e`, against the caller's multiplexer as
// production selects it: Rex when run from inside Rex, Herdr otherwise.
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test, vi} from "vitest";
import type {
  SubagentSpawnCommand,
  SubagentSpawnDetails,
} from "../subagent-tool/spawn.js";
import type {SubagentLaunchHandle} from "./launcher.js";
import type {LaunchRef} from "./refs.js";
import {closeLaunch, detectLaunchKind, selectLauncher} from "./registry.js";

const handles: SubagentLaunchHandle[] = [];
const tempDirs = new Set<string>();

afterEach(async () => {
  const running = [...handles];
  handles.length = 0;
  await Promise.allSettled(running.map((handle) => handle.stop()));

  const dirs = [...tempDirs];
  tempDirs.clear();
  await Promise.allSettled(
    dirs.map((dir) => rm(dir, {recursive: true, force: true})),
  );
});

describe.skipIf(process.env.AGENCY_E2E !== "1")(
  `${detectLaunchKind()} launcher contract`,
  () => {
    test("observes an argv-backed command that exits immediately", async () => {
      const cwd = await tempCwd();
      const handle = await start(cwd, {
        command: process.execPath,
        argv: ["-e", "process.exit(0)"],
        env: {},
        cwd,
      });

      await expect(
        handle.waitForExit(AbortSignal.timeout(5000)),
      ).resolves.toBeUndefined();
    }, 15_000);

    test("starts a child with cwd, env, argv, and its own terminal's markers", async () => {
      const cwd = await tempCwd();
      const reportPath = path.join(cwd, "report.json");
      const controlSocketPath = path.join(cwd, "control.sock");
      const handle = await start(
        cwd,
        {
          command: process.execPath,
          argv: ["-e", reportingChild(), reportPath, "prompt arg"],
          env: {
            AGENCY_CONTROL_SOCKET: controlSocketPath,
            SCOUT_DEPTH: "2",
          },
          cwd,
        },
        controlSocketPath,
      );

      await vi.waitFor(
        async () => {
          await expect(readReport(reportPath)).resolves.toEqual({
            pid: expect.any(Number),
            cwd,
            controlSocket: controlSocketPath,
            scoutDepth: "2",
            loginSentinel: "fresh-login",
            args: ["prompt arg"],
            marker: terminalMarker(handle.ref),
          });
        },
        {timeout: 5000, interval: 100},
      );
    }, 15_000);

    // Run from inside Rex, the caller's own session differs from the
    // subagent session, so closing must not rely on the caller's scope.
    test("keeps a released child running until its persisted ref is closed", async () => {
      const cwd = await tempCwd();
      const reportPath = path.join(cwd, "report.json");
      const handle = await start(cwd, {
        command: process.execPath,
        argv: ["-e", reportingChild(), reportPath],
        env: {},
        cwd,
      });
      const {pid} = await vi.waitFor(() => readReport(reportPath), {
        timeout: 5000,
        interval: 100,
      });

      // Release and readiness both end a pending watch, as production does.
      const watch = new AbortController();
      const watching = handle.waitForExit(watch.signal).catch(() => {});
      handle.release();
      watch.abort();
      await watching;
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(isAlive(pid)).toBe(true);

      const ref = structuredClone(handle.ref);
      await closeLaunch(ref);
      await vi.waitFor(() => expect(isAlive(pid)).toBe(false), {
        timeout: 5000,
        interval: 100,
      });
      await expect(closeLaunch(ref)).resolves.toBeUndefined();
    }, 20_000);
  },
);

async function start(
  cwd: string,
  command: SubagentSpawnCommand,
  controlSocketPath = path.join(cwd, "control.sock"),
): Promise<SubagentLaunchHandle> {
  const loginShellPath = path.join(cwd, "bash");
  await writeFakeLoginShell(loginShellPath);
  const launcher = selectLauncher(process.env, {loginShellPath});
  const handle = await launcher.start({
    name: `agency-launcher-${process.pid}-${Date.now()}`,
    command,
    details: spawnDetails(cwd, controlSocketPath),
  });
  handles.push(handle);
  return handle;
}

/**
 * Node script that reports its launch context, then stays alive for as long as
 * this test process does. A killed run skips `afterEach`, and the script's exit
 * is then what closes its terminal.
 */
function reportingChild(): string {
  return [
    "const fs = require('node:fs');",
    "fs.writeFileSync(process.argv[1], JSON.stringify({",
    "pid: process.pid,",
    "cwd: process.cwd(),",
    "controlSocket: process.env.AGENCY_CONTROL_SOCKET,",
    "scoutDepth: process.env.SCOUT_DEPTH,",
    "loginSentinel: process.env.AGENCY_LOGIN_SENTINEL,",
    "args: process.argv.slice(2),",
    "marker: process.env.REX_BLOCK ?? process.env.HERDR_TAB_ID,",
    "}));",
    "setInterval(() => {",
    `try { process.kill(${process.pid}, 0); } catch { process.exit(0); }`,
    "}, 1000);",
  ].join("");
}

/** The location marker the multiplexer gives the child's own terminal. */
function terminalMarker(ref: LaunchRef): string {
  switch (ref.kind) {
    case "herdr": {
      return ref.tabId;
    }
    case "rex": {
      return ref.blockId;
    }
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function spawnDetails(
  cwd: string,
  controlSocketPath: string,
): SubagentSpawnDetails {
  return {
    continuationId: "0123456789abcdef",
    invocation: 1,
    dir: cwd,
    promptPath: path.join(cwd, "prompt-1.md"),
    sessionPath: path.join(cwd, "session.jsonl"),
    endFilePath: path.join(cwd, "end-1.json"),
    controlSocketPath,
    stderrLogPath: path.join(cwd, "stderr.log"),
  };
}

async function tempCwd(): Promise<string> {
  const root = await realpath(tmpdir());
  const dir = await mkdtemp(path.join(root, "agency-launcher-"));
  tempDirs.add(dir);
  return dir;
}

async function readReport(reportPath: string) {
  return JSON.parse(await readFile(reportPath, "utf8")) as {
    pid: number;
    [key: string]: unknown;
  };
}

async function writeFakeLoginShell(shellPath: string): Promise<void> {
  const script = `#!/bin/sh
if [ "$1" != "-lc" ]; then
  exit 64
fi
shift
export AGENCY_LOGIN_SENTINEL=fresh-login
exec /bin/sh -c "$@"
`;
  await writeFile(shellPath, script, "utf8");
  await chmod(shellPath, 0o700);
}
