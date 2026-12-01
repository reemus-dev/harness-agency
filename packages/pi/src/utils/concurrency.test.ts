import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {describe, expect, test, vi} from "vitest";
import {
  createFileSlotLimiter,
  type FileSlotLockBackend,
  type FileSlotLockOptions,
} from "./concurrency.js";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "agency-locks-"));

  try {
    return await fn(dir);
  } finally {
    await rm(dir, {force: true, recursive: true});
  }
}

const lockedError = (): Error & {code: string} => {
  const error = new Error("locked") as Error & {code: string};
  error.code = "ELOCKED";
  return error;
};

type FakeLock = {
  filePath: string;
  options: FileSlotLockOptions;
};

const createFakeLockBackend = () => {
  const active = new Set<string>();
  const acquired: FakeLock[] = [];

  const backend: FileSlotLockBackend = {
    async lock(filePath, options) {
      if (active.has(filePath)) throw lockedError();
      active.add(filePath);
      acquired.push({filePath, options});

      return async () => {
        active.delete(filePath);
      };
    },
  };

  return {active, acquired, backend};
};

describe("createFileSlotLimiter", () => {
  test("acquires and releases a real proper-lockfile-backed slot", async () => {
    await withTempDir(async (rootDir) => {
      const limiter = createFileSlotLimiter({
        name: "real-backend",
        slots: 1,
        rootDir,
        staleMs: 20_000,
        pollIntervalMs: 1,
      });

      await expect(
        limiter.run({}, async (lease) => {
          expect(lease.slot).toBe(0);
          expect(lease.filePath).toBe(
            path.join(rootDir, "real-backend", "slot-0"),
          );
          return "ok";
        }),
      ).resolves.toBe("ok");
    });
  });

  test("acquires and releases one of the configured file slots", async () => {
    await withTempDir(async (rootDir) => {
      const fake = createFakeLockBackend();
      const limiter = createFileSlotLimiter({
        name: "cdp-localhost-9222",
        slots: 3,
        rootDir,
        staleMs: 20_000,
        pollIntervalMs: 1,
        random: () => 0,
        lockBackend: fake.backend,
      });

      const result = await limiter.run({}, async (lease) => {
        expect(lease.slot).toBe(0);
        expect(fake.active.has(lease.filePath)).toBe(true);
        return "ok";
      });

      expect(result).toBe("ok");
      expect(fake.active.size).toBe(0);
      expect(fake.acquired[0]?.options).toMatchObject({
        stale: 20_000,
        realpath: false,
        retries: 0,
      });
      expect(fake.acquired[0]?.filePath).toBe(
        path.join(rootDir, "cdp-localhost-9222", "slot-0"),
      );
    });
  });

  test("uses another slot when the randomized starting slot is busy", async () => {
    await withTempDir(async (rootDir) => {
      const fake = createFakeLockBackend();
      const limiter = createFileSlotLimiter({
        name: "shared",
        slots: 2,
        rootDir,
        staleMs: 20_000,
        pollIntervalMs: 1,
        random: () => 0,
        lockBackend: fake.backend,
      });

      const first = await limiter.acquire();
      const second = await limiter.acquire();

      expect(first.slot).toBe(0);
      expect(second.slot).toBe(1);

      await second.release();
      await first.release();
    });
  });

  test("waits until a slot is released", async () => {
    await withTempDir(async (rootDir) => {
      vi.useFakeTimers();
      const fake = createFakeLockBackend();
      const limiter = createFileSlotLimiter({
        name: "shared",
        slots: 1,
        rootDir,
        staleMs: 20_000,
        pollIntervalMs: 10,
        random: () => 0,
        lockBackend: fake.backend,
      });

      try {
        const first = await limiter.acquire();
        const secondPromise = limiter.acquire();
        let second: Awaited<typeof secondPromise> | undefined;
        void secondPromise.then((lease) => {
          second = lease;
        });

        await vi.advanceTimersByTimeAsync(10);
        expect(second).toBeUndefined();

        await first.release();
        await vi.advanceTimersByTimeAsync(10);
        await expect(secondPromise).resolves.toMatchObject({slot: 0});
        await second?.release();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  test("aborts while waiting for a slot", async () => {
    await withTempDir(async (rootDir) => {
      vi.useFakeTimers();
      const fake = createFakeLockBackend();
      const limiter = createFileSlotLimiter({
        name: "shared",
        slots: 1,
        rootDir,
        staleMs: 20_000,
        pollIntervalMs: 10,
        random: () => 0,
        lockBackend: fake.backend,
      });

      try {
        const first = await limiter.acquire();
        const controller = new AbortController();
        const waiting = limiter.acquire({signal: controller.signal});

        controller.abort(new Error("cancelled"));
        await vi.advanceTimersByTimeAsync(0);

        await expect(waiting).rejects.toThrow("cancelled");
        await first.release();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  test("releases the slot when the operation throws", async () => {
    await withTempDir(async (rootDir) => {
      const fake = createFakeLockBackend();
      const limiter = createFileSlotLimiter({
        name: "shared",
        slots: 1,
        rootDir,
        staleMs: 20_000,
        pollIntervalMs: 1,
        lockBackend: fake.backend,
      });

      await expect(
        limiter.run({}, async () => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(fake.active.size).toBe(0);
    });
  });
});
