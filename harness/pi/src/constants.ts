/**
 * Constants shared across Agency modules: cross-cutting contracts
 * (persisted-entry tags, env-var names, shared directory roots) where a
 * divergent second copy would silently break a producer/consumer pair. Keep
 * local-detail constants — timeouts, file modes, labels used by one file — in
 * their own module; this is not a catch-all.
 */

import {lstat, mkdir, realpath} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {globalAgencyDir} from "@reemus/harness-agency-core";
import packageJson from "../package.json" with {type: "json"};

/** Custom session entry tag for the persisted Agency selection. */
export const ACTIVE_AGENT_SELECTION_ENTRY_TYPE = "agency:active-agent";

/** Persisted active-agent custom entry data version. */
export const ACTIVE_AGENT_SELECTION_DATA_VERSION = 1;

/** Custom session entry tag for the tools "Default Pi" restores. */
export const BASELINE_TOOLS_ENTRY_TYPE = "agency:baseline-tools";

/** Persisted baseline-tools custom entry data version. */
export const BASELINE_TOOLS_DATA_VERSION = 1;

/** Env var selecting the startup agent for a primary session. */
export const AGENCY_AGENT_ID_ENV = "AGENCY_AGENT_ID";

/** Env var holding the agent id a child should activate. */
export const AGENCY_SUBAGENT_ID_ENV = "AGENCY_SUBAGENT_ID";

/**
 * Env var holding the ID of the process that runs the subagent. A Pi started
 * from the subagent's shell inherits the subagent's environment, and this tells
 * it the run is not its own.
 */
export const AGENCY_SUBAGENT_PID_ENV = "AGENCY_SUBAGENT_PID";

/** Env var holding the spawning parent Pi session id. */
export const AGENCY_PARENT_SESSION_ID_ENV = "AGENCY_PARENT_SESSION_ID";

/** Env var holding the child control socket path supplied by the parent. */
export const AGENCY_CONTROL_SOCKET_ENV = "AGENCY_CONTROL_SOCKET";

/**
 * Env var holding the path where a child writes its final status, so the result
 * outlives the child process and its control socket.
 */
export const AGENCY_END_FILE_ENV = "AGENCY_END_FILE";

/**
 * Env var naming an Agency extension that subagents load in place of an
 * installed Agency. The `dev:*` tasks set it to the source.
 */
export const AGENCY_PI_EXTENSION_ENV = "AGENCY_PI_EXTENSION";

/**
 * Env var holding Agency's project trust decision and the folder it holds for.
 * A child reads the same Agency config as the parent that chose it, and Agency
 * keeps its decision across Pi's `/reload`.
 */
export const AGENCY_PROJECT_TRUST_ENV = "AGENCY_PROJECT_TRUST";

/** The npm name of this package, which marks a copy of Agency among extensions. */
export const AGENCY_PACKAGE_NAME = "@reemus/pi-agency";

/**
 * This copy's version. A parent hands a child its task only when the child's
 * Agency has the same version.
 */
export const AGENCY_VERSION = packageJson.version;

// ── Agency directory roots ─────────
// Shared so config-loading, spawn, and prune all resolve the same
// paths. A divergent copy would split where data is written vs. read.

const SESSIONS_DIR = "sessions";
const STATE_DIR = "state";

/** Durable subagent session store, in the global Agency folder. */
export function agencySessionsRoot(agencyDir = globalAgencyDir()): string {
  return path.join(agencyDir, SESSIONS_DIR);
}

/** Durable cross-process Agency state, in the global Agency folder. */
export function agencyStateRoot(agencyDir = globalAgencyDir()): string {
  return path.join(agencyDir, STATE_DIR);
}

/**
 * Pi's exact slug for a folder, as in its session folders, so an Agency run
 * matches Pi's own session log by plain string equality. Only `/ \ :` are
 * replaced, so the slug can still contain spaces and quotes: never place it on
 * a shell-interpolated path.
 */
export function slugifyAbsolutePath(filePath: string): string {
  const resolved = path.resolve(filePath);
  return `--${resolved.replace(/^[/\\]/u, "").replaceAll(/[/\\:]/gu, "-")}--`;
}

// ── Agency temp directory ─────────
// Ephemeral runtime artifacts (control sockets, stderr captures,
// cross-process locks) live here, not in the durable store. Shared so
// every caller resolves the same root.

const TEMP_DIR = "pi-agency";
const LOCKS_DIR = "locks";
const TEMP_DIR_MODE = 0o700;

/**
 * The temp root for ephemeral Agency artifacts, created if missing. It prefers
 * the short `/tmp` (`/private/tmp` on macOS) over the longer `os.tmpdir()`, so
 * the unix sockets bound here stay under the platform's `sun_path` limit, and
 * falls back to `os.tmpdir()` when `/tmp` is unavailable. Every account shares
 * `/tmp`, so each gets its own folder, which must be private to it.
 */
export async function ensureAgencyTempDirectory(): Promise<string> {
  const base = await realpath("/tmp").catch(() => realpath(os.tmpdir()));
  const uid = process.getuid?.();
  const dir = path.join(
    base,
    uid === undefined ? TEMP_DIR : `${TEMP_DIR}-${uid}`,
  );

  await mkdir(dir, {recursive: true, mode: TEMP_DIR_MODE});
  const stats = await lstat(dir);
  const owned = uid === undefined || stats.uid === uid;
  if (!stats.isDirectory() || !owned || (stats.mode & 0o077) !== 0) {
    throw new Error(
      `${dir} must be a folder that only you can access. Remove it and try again.`,
    );
  }
  return dir;
}

/** Root for Agency's cross-process file locks. */
export async function agencyLocksDirectory(): Promise<string> {
  return path.join(await ensureAgencyTempDirectory(), LOCKS_DIR);
}
