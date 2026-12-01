import {
  appendFile,
  mkdtemp,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import {SessionFileMonitor} from "./session-file.js";
import type {SessionMonitorSnapshot} from "./types.js";

const tempDirs: string[] = [];
const monitors: SessionFileMonitor[] = [];

afterEach(async () => {
  for (const monitor of monitors.splice(0)) {
    monitor.stop();
  }

  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("SessionFileMonitor", () => {
  test("starts before the file exists and later observes creation", async () => {
    const {sessionPath, snapshots} = await startMonitor();

    expect(snapshots.at(-1)).toMatchObject({
      exists: false,
      state: {kind: "initializing", reason: "missing_file"},
    });

    await writeFile(sessionPath, `${jsonLine(userEntry())}\n`);
    await readLatestMonitor();

    expect(snapshots.at(-1)).toMatchObject({
      exists: true,
      entryCount: 1,
      messageCount: 1,
      state: {kind: "running", activity: "assistant"},
    });
  });

  test("automatically emits changed snapshots without idle duplicates", async () => {
    const {sessionPath, snapshots} = await startMonitor({pollIntervalMs: 10});

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      exists: false,
      state: {kind: "initializing", reason: "missing_file"},
    });

    await appendFile(sessionPath, `${jsonLine(userEntry())}\n`);
    const observed = await waitForSnapshot(snapshots, (snapshot) => {
      return snapshot.exists && snapshot.messageCount === 1;
    });

    expect(observed).toMatchObject({
      state: {kind: "running", activity: "assistant"},
    });

    const countAfterChange = snapshots.length;
    await sleep(30);
    expect(snapshots).toHaveLength(countAfterChange);
  });

  test("processes multiple lines appended in one burst exactly once", async () => {
    const {sessionPath, monitor} = await startMonitor();

    await appendFile(
      sessionPath,
      [
        jsonLine(userEntry()),
        jsonLine(assistantEntry({stopReason: "stop", text: "done"})),
      ].join("\n") + "\n",
    );

    const snapshot = await monitor.readNow();

    expect(snapshot).toMatchObject({
      entryCount: 2,
      messageCount: 2,
      lastAssistantText: "done",
      state: {kind: "finished", outcome: "completed", stopReason: "stop"},
    });

    expect(await monitor.readNow()).toMatchObject({
      entryCount: 2,
      messageCount: 2,
    });
  });

  test("keeps partial final lines until a later append completes them", async () => {
    const {sessionPath, monitor} = await startMonitor();
    const line = jsonLine(userEntry());

    await appendFile(sessionPath, line.slice(0, -2));
    expect(await monitor.readNow()).toMatchObject({
      exists: true,
      entryCount: 0,
      state: {kind: "initializing", reason: "empty_file"},
    });

    await appendFile(sessionPath, `${line.slice(-2)}\n`);
    expect(await monitor.readNow()).toMatchObject({
      entryCount: 1,
      messageCount: 1,
      state: {kind: "running", activity: "assistant"},
    });
  });

  test("resets offsets and parsed state after truncation", async () => {
    const {sessionPath, monitor} = await startMonitor();

    await writeFile(
      sessionPath,
      `${jsonLine(assistantEntry({stopReason: "stop", text: "old"}))}\n`,
    );
    expect(await monitor.readNow()).toMatchObject({
      entryCount: 1,
      lastAssistantText: "old",
      state: {kind: "finished"},
    });

    await truncate(sessionPath, 0);
    expect(await monitor.readNow()).toMatchObject({
      entryCount: 0,
      lastAssistantText: undefined,
      state: {kind: "initializing", reason: "empty_file"},
    });

    await appendFile(sessionPath, `${jsonLine(userEntry())}\n`);
    expect(await monitor.readNow()).toMatchObject({
      entryCount: 1,
      lastAssistantText: undefined,
      state: {kind: "running", activity: "assistant"},
    });
  });

  test("stop is idempotent and freezes automatic updates", async () => {
    const {sessionPath, monitor} = await startMonitor({pollIntervalMs: 10});

    monitor.stop();
    monitor.stop();
    await appendFile(sessionPath, `${jsonLine(userEntry())}\n`);
    await sleep(30);

    expect(monitor.snapshot()).toMatchObject({
      exists: false,
      state: {kind: "initializing", reason: "missing_file"},
    });

    expect(await monitor.readNow()).toMatchObject({
      exists: true,
      entryCount: 1,
      state: {kind: "running", activity: "assistant"},
    });
  });

  test("replays a real session fixture as a growing file", async () => {
    const lines = await readFixtureLines();
    const {sessionPath, monitor, snapshots} = await startMonitor();

    expect(snapshots.at(-1)).toMatchObject({
      exists: false,
      state: {kind: "initializing", reason: "missing_file"},
    });

    await appendFile(sessionPath, `${lines.slice(0, 4).join("\n")}\n`);
    expect(await monitor.readNow()).toMatchObject({
      exists: true,
      messageCount: 2,
      state: {kind: "running", activity: "tool"},
    });

    for (const line of lines.slice(4)) {
      await appendFile(sessionPath, `${line}\n`);
      await monitor.readNow();
    }

    expect(monitor.snapshot()).toMatchObject({
      agentId: "scout",
      entryCount: 8,
      messageCount: 5,
      state: {kind: "finished", outcome: "completed", stopReason: "stop"},
    });

    await appendFile(sessionPath, `${jsonLine(userEntry())}\n`);
    expect(await monitor.readNow()).toMatchObject({
      entryCount: 9,
      messageCount: 6,
      state: {kind: "running", activity: "assistant"},
    });
  });
});

async function startMonitor(options: {pollIntervalMs?: number} = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "agency-monitor-"));
  tempDirs.push(dir);
  const sessionPath = path.join(dir, "session.jsonl");
  const snapshots: SessionMonitorSnapshot[] = [];
  const monitor = new SessionFileMonitor(sessionPath, {
    pollIntervalMs: options.pollIntervalMs,
    onSnapshot: (snapshot) => void snapshots.push(snapshot),
  });
  monitors.push(monitor);
  await monitor.start();

  return {dir, sessionPath, monitor, snapshots};
}

async function readLatestMonitor() {
  const monitor = monitors.at(-1);
  if (!monitor) throw new TypeError("No monitor started");
  return await monitor.readNow();
}

async function readFixtureLines() {
  const text = await readFile(
    new URL("fixtures/session-tool-cycle.jsonl", import.meta.url),
    "utf8",
  );
  return text.trimEnd().split("\n");
}

async function waitForSnapshot(
  snapshots: SessionMonitorSnapshot[],
  predicate: (snapshot: SessionMonitorSnapshot) => boolean,
) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const snapshot = snapshots.find(predicate);
    if (snapshot) return snapshot;
    await sleep(5);
  }

  throw new TypeError("Timed out waiting for session monitor snapshot");
}

function jsonLine(value: unknown) {
  return JSON.stringify(value);
}

function userEntry() {
  return {
    type: "message",
    message: {role: "user", content: "hello"},
  };
}

function assistantEntry(params: {stopReason: string; text: string}) {
  return {
    type: "message",
    message: {
      role: "assistant",
      content: [{type: "text", text: params.text}],
      stopReason: params.stopReason,
    },
  };
}

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
