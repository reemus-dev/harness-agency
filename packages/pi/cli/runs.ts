import {randomUUID} from "node:crypto";
import {access, readdir, rename, rm, writeFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {z} from "zod";
import {readJsonFileIfExists} from "@reemus/harness-agency-core/utils/filesystem";
import {agencySessionsRoot, slugifyAbsolutePath} from "../src/constants.js";
import {LaunchRefSchema} from "../src/launchers/refs.js";
import {closeLaunch} from "../src/launchers/registry.js";
import {ControlSocketClient} from "../src/session-control/client.js";
import {
  type ControlEndStatus,
  ControlEndStatusSchema,
  type ControlStatus,
} from "../src/session-control/protocol.js";
import {CONTINUATION_ID_PATTERN} from "../src/subagent-tool/spawn.js";

/** Run directory group holding every CLI-started subagent. */
export const CLI_GROUP = "cli";

const RECORD_FILE_PATTERN = /^run-(\d+)\.json$/u;
const SOCKET_PROBE_TIMEOUT_MS = 2000;
const DATA_FILE_MODE = 0o600;

/**
 * Handoff between CLI processes for one invocation. `start` and `continue`
 * write it after launch; `wait` and `stop` set `closedAt` once they close the
 * tab.
 */
const RunRecordSchema = z.strictObject({
  v: z.literal(2),
  id: z.string(),
  invocation: z.number().int().positive(),
  agentId: z.string(),
  name: z.string(),
  cwd: z.string(),
  variant: z.string().optional(),
  model: z.string().optional(),
  thinking: z.string().optional(),
  piArgs: z.array(z.string()).optional(),
  sessionPath: z.string(),
  controlSocketPath: z.string(),
  stderrLogPath: z.string(),
  endFilePath: z.string(),
  launch: LaunchRefSchema,
  startedAt: z.iso.datetime(),
  closedAt: z.iso.datetime().optional(),
});

/** Records from before launch refs, when every child ran in Herdr. */
const RunRecordV1Schema = RunRecordSchema.omit({v: true, launch: true})
  .extend({v: z.literal(1), tabId: z.string()})
  .transform(({tabId, ...record}) => ({
    ...record,
    v: 2 as const,
    launch: {kind: "herdr" as const, tabId},
  }));

const StoredRunRecordSchema = z.union([RunRecordSchema, RunRecordV1Schema]);

export type RunRecord = z.infer<typeof RunRecordSchema>;

/** Latest invocation of one CLI subagent and its run directory. */
export type Run = {dir: string; record: RunRecord};

export type RunEnd = {type: "ended"; status: ControlEndStatus} | {type: "lost"};

export type RunState = {type: "running"; status: ControlStatus} | RunEnd;

// ─── Records ───

/**
 * Publishes a record by rename, so other CLI processes never read a partial
 * file and a failed update keeps the previous record.
 */
export async function writeRunRecord(dir: string, record: RunRecord) {
  const filePath = path.join(dir, `run-${record.invocation}.json`);
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;

  try {
    await writeFile(temporaryPath, `${JSON.stringify(record, null, 2)}\n`, {
      encoding: "utf8",
      mode: DATA_FILE_MODE,
      flag: "wx",
    });
    await rename(temporaryPath, filePath);
  } catch (cause) {
    await rm(temporaryPath, {force: true});
    throw cause;
  }
}

/** Finds a CLI subagent by ID across every project's run directories. */
export async function findRun(
  id: string,
  homedir = os.homedir(),
): Promise<Run> {
  if (!CONTINUATION_ID_PATTERN.test(id)) {
    throw new TypeError(`Invalid subagent ID: "${id}"`);
  }

  const root = agencySessionsRoot(homedir);
  for (const slug of await listDirs(root)) {
    const dir = path.join(root, slug, CLI_GROUP, id);
    const record = await readLatestRecord(dir);
    if (record) return {dir, record};
  }

  throw new Error(`Subagent not found: ${id}`);
}

/** CLI subagents, newest first, optionally limited to one cwd. */
export async function listRuns(options: {
  cwd?: string;
  homedir?: string;
}): Promise<Run[]> {
  const root = agencySessionsRoot(options.homedir);
  const slugs = options.cwd
    ? [slugifyAbsolutePath(options.cwd)]
    : await listDirs(root);

  const runs: Run[] = [];
  for (const slug of slugs) {
    const groupDir = path.join(root, slug, CLI_GROUP);
    for (const id of await listDirs(groupDir)) {
      const dir = path.join(groupDir, id);
      const record = await readLatestRecord(dir);
      if (record) runs.push({dir, record});
    }
  }

  return runs.toSorted((a, b) =>
    b.record.startedAt.localeCompare(a.record.startedAt),
  );
}

async function readLatestRecord(dir: string): Promise<RunRecord | undefined> {
  const invocations = (await readdir(dir).catch(() => []))
    .map((entry) => RECORD_FILE_PATTERN.exec(entry)?.[1])
    .filter((value) => value !== undefined)
    .map(Number);
  if (invocations.length === 0) return;

  const latest = Math.max(...invocations);
  const record = await readJsonFileIfExists(
    path.join(dir, `run-${latest}.json`),
  );
  return record === null ? undefined : StoredRunRecordSchema.parse(record);
}

async function listDirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, {withFileTypes: true});
    return entries.filter((entry) => entry.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

// ─── State ───

/**
 * Derives a run's state: the child's end file wins, then a live control socket,
 * otherwise the child is gone without a result.
 */
export async function readRunState(record: RunRecord): Promise<RunState> {
  const ended = await readEndStatus(record.endFilePath);
  if (ended) return {type: "ended", status: ended};

  if (!record.closedAt) {
    const status = await probeStatus(record.controlSocketPath);
    if (status) return toState(status);
  }

  return readLateEnd(record);
}

/** Waits for a run to end, from its end file or its live socket. */
export async function waitForRunEnd(
  record: RunRecord,
  signal: AbortSignal,
): Promise<RunEnd> {
  const ended = await readEndStatus(record.endFilePath);
  if (ended) return {type: "ended", status: ended};

  if (!record.closedAt && (await exists(record.controlSocketPath))) {
    let client: ControlSocketClient | undefined;
    try {
      client = await ControlSocketClient.connect(record.controlSocketPath, {
        signal,
        timeoutMs: SOCKET_PROBE_TIMEOUT_MS,
      });
      await client.waitForEnd({signal});

      // The child writes its end file before emitting the event; a live
      // status read covers a failed write.
      const status =
        (await readEndStatus(record.endFilePath)) ??
        (await client.status({signal}));
      const state = toState(status);
      if (state.type === "ended") return state;
    } catch (cause) {
      if (signal.aborted) throw cause;
    } finally {
      client?.close();
    }
  }

  return readLateEnd(record);
}

function toState(status: ControlStatus): RunState {
  const {endEvent} = status;
  return endEvent
    ? {type: "ended", status: {...status, endEvent}}
    : {type: "running", status};
}

/** Re-reads the end file in case the child ended while being probed. */
async function readLateEnd(record: RunRecord): Promise<RunEnd> {
  const ended = await readEndStatus(record.endFilePath);
  return ended ? {type: "ended", status: ended} : {type: "lost"};
}

async function readEndStatus(
  endFilePath: string,
): Promise<ControlEndStatus | undefined> {
  const status = await readJsonFileIfExists(endFilePath);
  return status === null ? undefined : ControlEndStatusSchema.parse(status);
}

async function probeStatus(
  socketPath: string,
): Promise<ControlStatus | undefined> {
  if (!(await exists(socketPath))) return;

  let client: ControlSocketClient | undefined;
  try {
    client = await ControlSocketClient.connect(socketPath, {
      timeoutMs: SOCKET_PROBE_TIMEOUT_MS,
    });
    return await client.status({timeoutMs: SOCKET_PROBE_TIMEOUT_MS});
  } catch {
    return undefined;
  } finally {
    client?.close();
  }
}

/** Sends an abort request to a live child, if it can be reached. */
export async function requestAbort(record: RunRecord): Promise<boolean> {
  if (record.closedAt || !(await exists(record.controlSocketPath))) {
    return false;
  }

  let client: ControlSocketClient | undefined;
  try {
    client = await ControlSocketClient.connect(record.controlSocketPath, {
      timeoutMs: SOCKET_PROBE_TIMEOUT_MS,
    });
    await client.abort({timeoutMs: SOCKET_PROBE_TIMEOUT_MS});
    return true;
  } catch {
    return false;
  } finally {
    client?.close();
  }
}

// ─── Cleanup ───

/** Closes the run's tab and marks the invocation collected. */
export async function closeRun(run: Run): Promise<RunRecord> {
  const {dir, record} = run;
  if (record.closedAt) return record;

  await closeLaunch(record.launch);

  const closed = {...record, closedAt: new Date().toISOString()};
  await writeRunRecord(dir, closed);
  return closed;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
