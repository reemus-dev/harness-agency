import {mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import * as lockfile from "proper-lockfile";

const DEFAULT_ROOT_DIR = path.join(tmpdir(), "reemus-harness-locks");
const DEFAULT_STALE_MS = 20_000;
const DEFAULT_POLL_INTERVAL_MS = {min: 50, max: 250};
const LOCKED_ERROR_CODE = "ELOCKED";

type PollInterval =
  | number
  | {
      min: number;
      max: number;
    };

export type FileSlotLockOptions = {
  stale: number;
  update?: number;
  realpath: false;
  retries: 0;
  onCompromised: (error: Error) => void;
};

export type FileSlotLockBackend = {
  lock(
    filePath: string,
    options: FileSlotLockOptions,
  ): Promise<() => Promise<void>>;
};

export type FileSlotLimiterOptions = {
  /** Stable name shared by every process that should contend for the same slots. */
  name: string;
  slots: number;
  rootDir?: string;
  staleMs?: number;
  updateMs?: number;
  pollIntervalMs?: PollInterval;
  random?: () => number;
  lockBackend?: FileSlotLockBackend;
};

export type FileSlotAcquireOptions = {
  signal?: AbortSignal;
};

export type FileSlotLease = {
  slot: number;
  filePath: string;
  release(): Promise<void>;
};

export type FileSlotOperation<Result> = (
  lease: FileSlotLease,
) => Promise<Result>;

export type FileSlotLimiter = {
  acquire(options?: FileSlotAcquireOptions): Promise<FileSlotLease>;
  run<Result>(
    options: FileSlotAcquireOptions,
    operation: FileSlotOperation<Result>,
  ): Promise<Result>;
};

const properLockfileBackend: FileSlotLockBackend = {
  async lock(filePath, options) {
    return await lockfile.lock(filePath, options);
  },
};

const sanitizeName = (name: string): string => {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new TypeError("File slot limiter name must not be empty");
  }

  return encodeURIComponent(trimmed);
};

const validateSlots = (slots: number): void => {
  if (!Number.isInteger(slots) || slots <= 0) {
    throw new RangeError("File slot limiter slots must be a positive integer");
  }
};

const validatePositive = (value: number, label: string): void => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a finite number greater than 0`);
  }
};

const normalizePollInterval = (pollIntervalMs?: PollInterval) => {
  if (pollIntervalMs === undefined) return DEFAULT_POLL_INTERVAL_MS;

  if (typeof pollIntervalMs === "number") {
    validatePositive(pollIntervalMs, "File slot limiter poll interval");
    return {min: pollIntervalMs, max: pollIntervalMs};
  }

  validatePositive(
    pollIntervalMs.min,
    "File slot limiter minimum poll interval",
  );
  validatePositive(
    pollIntervalMs.max,
    "File slot limiter maximum poll interval",
  );

  if (pollIntervalMs.max < pollIntervalMs.min) {
    throw new RangeError(
      "File slot limiter maximum poll interval must be greater than or equal to the minimum",
    );
  }

  return pollIntervalMs;
};

const isLockBusy = (error: unknown): boolean => {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as {code?: unknown}).code === LOCKED_ERROR_CODE
  );
};

const toError = (value: unknown, fallbackMessage: string): Error => {
  if (value instanceof Error) return value;
  if (typeof value === "string" && value.length > 0) return new Error(value);
  return new Error(fallbackMessage);
};

const abortError = (signal: AbortSignal): Error => {
  return toError(signal.reason, "This operation was aborted.");
};

const sleep = async (
  milliseconds: number,
  signal?: AbortSignal,
): Promise<void> => {
  if (signal?.aborted) throw abortError(signal);

  await new Promise<void>((resolve, reject) => {
    let settled = false;

    const cleanup = (): void => {
      signal?.removeEventListener("abort", onAbort);
    };
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const timeout = setTimeout(() => settle(resolve), milliseconds);
    const onAbort = (): void => {
      clearTimeout(timeout);
      settle(() => reject(abortError(signal as AbortSignal)));
    };

    signal?.addEventListener("abort", onAbort, {once: true});
  });
};

const randomInt = (upperExclusive: number, random: () => number): number => {
  return Math.floor(random() * upperExclusive);
};

const randomDelay = (
  interval: {min: number; max: number},
  random: () => number,
): number => {
  if (interval.min === interval.max) return interval.min;
  return (
    interval.min + Math.floor(random() * (interval.max - interval.min + 1))
  );
};

export function createFileSlotLimiter(
  options: FileSlotLimiterOptions,
): FileSlotLimiter {
  validateSlots(options.slots);
  const name = sanitizeName(options.name);
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  validatePositive(staleMs, "File slot limiter staleMs");

  if (options.updateMs !== undefined) {
    validatePositive(options.updateMs, "File slot limiter updateMs");
  }

  const rootDir = options.rootDir ?? DEFAULT_ROOT_DIR;
  const limiterDir = path.join(rootDir, name);
  const pollInterval = normalizePollInterval(options.pollIntervalMs);
  const random = options.random ?? Math.random;
  const lockBackend = options.lockBackend ?? properLockfileBackend;

  const acquireSlot = async (
    slot: number,
    signal: AbortSignal | undefined,
  ): Promise<FileSlotLease | undefined> => {
    signal?.throwIfAborted();

    const filePath = path.join(limiterDir, `slot-${slot}`);
    let compromised: Error | undefined;

    let releaseLock: (() => Promise<void>) | undefined;
    try {
      releaseLock = await lockBackend.lock(filePath, {
        stale: staleMs,
        update: options.updateMs,
        realpath: false,
        retries: 0,
        onCompromised(error) {
          compromised = error;
        },
      });
    } catch (error) {
      if (isLockBusy(error)) return;
      throw error;
    }

    let released = false;
    return {
      slot,
      filePath,
      async release() {
        if (released) return;
        released = true;

        try {
          await releaseLock?.();
        } catch (error) {
          if (compromised === undefined) throw error;
        }

        if (compromised !== undefined) {
          throw compromised;
        }
      },
    };
  };

  const acquire = async (
    acquireOptions: FileSlotAcquireOptions = {},
  ): Promise<FileSlotLease> => {
    await mkdir(limiterDir, {recursive: true});

    while (true) {
      acquireOptions.signal?.throwIfAborted();
      const start = randomInt(options.slots, random);

      for (let offset = 0; offset < options.slots; offset += 1) {
        const slot = (start + offset) % options.slots;
        const lease = await acquireSlot(slot, acquireOptions.signal);
        if (lease) return lease;
      }

      await sleep(randomDelay(pollInterval, random), acquireOptions.signal);
    }
  };

  return {
    acquire,
    async run<Result>(
      runOptions: FileSlotAcquireOptions,
      operation: FileSlotOperation<Result>,
    ): Promise<Result> {
      const lease = await acquire(runOptions);
      let operationError: unknown;
      let releaseError: unknown;
      let result: Result | undefined;
      let hasResult = false;

      try {
        result = await operation(lease);
        hasResult = true;
      } catch (error) {
        operationError = error;
      }

      try {
        await lease.release();
      } catch (error) {
        releaseError = error;
      }

      if (operationError !== undefined) {
        throw toError(operationError, "File slot limiter operation failed");
      }
      if (releaseError !== undefined) {
        throw toError(releaseError, "File slot limiter release failed");
      }
      if (hasResult) return result as Result;

      throw new Error("File slot limiter operation did not produce a result");
    },
  };
}
