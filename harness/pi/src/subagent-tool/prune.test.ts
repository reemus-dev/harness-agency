import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import {pruneAgencySessions} from "./prune.js";

const tempDirs = new Set<string>();

afterEach(async () => {
  const dirs = [...tempDirs];
  tempDirs.clear();
  await Promise.allSettled(
    dirs.map((dir) => rm(dir, {recursive: true, force: true})),
  );
});

describe("pruneAgencySessions", () => {
  test("removes runs older than the TTL and prunes empty parents", async () => {
    const root = await tempRoot();
    const now = Date.now();
    const maxAgeMs = 1000;
    const OLD = 60_000;

    await makeRun(root, "slugA", "sess1", "old", OLD, now);
    await makeRun(root, "slugA", "sess1", "fresh", 0, now);
    await makeRun(root, "slugA", "sess2", "old", OLD, now);
    await makeRun(root, "slugB", "sess3", "old", OLD, now);

    await pruneAgencySessions({sessionsRoot: root, now, maxAgeMs});

    // Old leaf removed, fresh leaf kept.
    await expectMissing(path.join(root, "slugA", "sess1", "old"));
    await expectExists(path.join(root, "slugA", "sess1", "fresh"));

    // sess1 kept because it still holds fresh. sess2 emptied then removed.
    await expectExists(path.join(root, "slugA", "sess1"));
    await expectMissing(path.join(root, "slugA", "sess2"));

    // slugA kept because it holds sess1. slugB fully emptied then removed.
    await expectExists(path.join(root, "slugA"));
    await expectMissing(path.join(root, "slugB"));
  });

  test("keeps a continuation whose new invocation refreshed its directory", async () => {
    const root = await tempRoot();
    const now = Date.now();
    const maxAgeMs = 1000;
    const continuationDir = await makeRun(
      root,
      "slugA",
      "sess1",
      "continued",
      60_000,
      now,
    );

    await writeFile(path.join(continuationDir, "prompt-2.md"), "new");
    await pruneAgencySessions({sessionsRoot: root, now, maxAgeMs});

    await expectExists(continuationDir);
  });

  test("missing sessionsRoot is a no-op", async () => {
    const root = path.join(await tempRoot(), "does-not-exist");
    await expect(
      pruneAgencySessions({sessionsRoot: root, now: Date.now()}),
    ).resolves.toBeUndefined();
  });
});

async function tempRoot(): Promise<string> {
  const base = await realpath(tmpdir());
  const dir = await mkdtemp(path.join(base, "agency-prune-"));
  tempDirs.add(dir);
  return dir;
}

async function makeRun(
  root: string,
  slug: string,
  session: string,
  continuation: string,
  ageMs: number,
  now: number,
): Promise<string> {
  const dir = path.join(root, slug, session, continuation);
  await mkdir(dir, {recursive: true});
  await writeFile(path.join(dir, "prompt-1.md"), "x");
  if (ageMs > 0) {
    const seconds = (now - ageMs) / 1000;
    await utimes(dir, seconds, seconds);
  }
  return dir;
}

async function expectExists(target: string): Promise<void> {
  await expect(stat(target)).resolves.toBeDefined();
}

async function expectMissing(target: string): Promise<void> {
  await expect(stat(target)).rejects.toThrow();
}
