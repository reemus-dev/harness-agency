import {readdir, rm, rmdir, stat} from "node:fs/promises";
import path from "node:path";

/** Default retention for durable subagent continuation data: 365 days. */
const DEFAULT_SESSION_TTL_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Removes subagent continuation dirs older than `maxAgeMs` from the durable
 * sessions store, then prunes the now-empty session/project parents.
 *
 * Best-effort: per-entry failures are swallowed so one unreadable dir never
 * aborts the sweep, and a missing root is a no-op. Callers finish it before
 * anything can continue a run, so it never removes a run in use.
 *
 * Layout walked: `<sessionsRoot>/<cwd slug>/<group>/<continuationId>/`, where
 * the group is the parent session's folder, or `cli` for runs the CLI started.
 */
export async function pruneAgencySessions(options: {
  sessionsRoot: string;
  now: number;
  maxAgeMs?: number;
}): Promise<void> {
  const {sessionsRoot, now} = options;
  const cutoff = now - (options.maxAgeMs ?? DEFAULT_SESSION_TTL_MS);

  for (const slug of await listDirs(sessionsRoot)) {
    const slugDir = path.join(sessionsRoot, slug);

    for (const session of await listDirs(slugDir)) {
      const sessionDir = path.join(slugDir, session);
      await pruneSessionDir(sessionDir, cutoff);
      await removeIfEmpty(sessionDir);
    }

    await removeIfEmpty(slugDir);
  }
}

async function pruneSessionDir(
  sessionDir: string,
  cutoff: number,
): Promise<void> {
  for (const continuation of await listDirs(sessionDir)) {
    const continuationDir = path.join(sessionDir, continuation);
    if (await isOlderThan(continuationDir, cutoff)) {
      await rm(continuationDir, {recursive: true, force: true}).catch(() => {});
    }
  }
}

async function isOlderThan(dir: string, cutoff: number): Promise<boolean> {
  try {
    const {mtimeMs} = await stat(dir);
    return mtimeMs < cutoff;
  } catch {
    return false;
  }
}

async function listDirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, {withFileTypes: true});
    return entries.filter((entry) => entry.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function removeIfEmpty(dir: string): Promise<void> {
  try {
    const entries = await readdir(dir);
    if (entries.length === 0) {
      await rmdir(dir);
    }
  } catch {
    // Best-effort: a non-empty dir (raced) or removal failure is fine.
  }
}
