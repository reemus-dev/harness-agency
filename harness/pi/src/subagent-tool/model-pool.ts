import {randomUUID} from "node:crypto";
import {mkdir, rename, rm, writeFile} from "node:fs/promises";
import path from "node:path";
import {z} from "zod";
import {createFileSlotLimiter} from "@reemus/harness-agency-core/utils/concurrency";
import {readJsonFileIfExists} from "@reemus/harness-agency-core/utils/filesystem";
import type {AgentModelTarget} from "../config.js";
import {agencyStateRoot, slugifyAbsolutePath} from "../constants.js";

const STATE_FILENAME = "round-robin.json";
const LOCK_NAME = "round-robin";
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const CursorSchema = z.number().int().nonnegative();
const ModelPoolStateSchema = z.strictObject({
  default: CursorSchema.optional(),
  variants: z.record(z.string(), CursorSchema).default({}),
});

type ModelPoolState = z.infer<typeof ModelPoolStateSchema>;

export type AllocateModelTargetParams = {
  agentPath: string;
  models: readonly AgentModelTarget[];
  agencyDir: string;
  variant?: string;
  signal?: AbortSignal;
};

/** Allocates the next target in one agent model pool across Agency processes. */
export async function allocateModelTarget(
  params: AllocateModelTargetParams,
): Promise<AgentModelTarget> {
  const {agentPath, agencyDir, models, variant, signal} = params;

  const firstTarget = models[0];
  if (!firstTarget) {
    throw new TypeError("A model pool must contain at least one target");
  }

  if (models.length === 1) return firstTarget;

  const statePath = modelPoolStatePath(agentPath, agencyDir);
  const stateDir = path.dirname(statePath);
  await mkdir(stateDir, {recursive: true, mode: DIR_MODE});
  const limiter = createFileSlotLimiter({
    name: LOCK_NAME,
    slots: 1,
    rootDir: stateDir,
  });

  return limiter.run({signal}, async () => {
    const state = await readState(statePath);
    const cursor = getCursor(state, variant);
    const index = cursor % models.length;
    const target = models[index] ?? firstTarget;

    setCursor(state, variant, (index + 1) % models.length);
    await writeState(statePath, state);

    return target;
  });
}

/** Resolves the readable cursor-state path for one agent definition. */
export function modelPoolStatePath(
  agentPath: string,
  agencyDir: string,
): string {
  return path.join(
    agencyStateRoot(agencyDir),
    slugifyAbsolutePath(agentPath),
    STATE_FILENAME,
  );
}

async function readState(statePath: string): Promise<ModelPoolState> {
  const value = await readJsonFileIfExists(statePath);
  return value === null ? {variants: {}} : ModelPoolStateSchema.parse(value);
}

function getCursor(state: ModelPoolState, variant: string | undefined): number {
  if (variant === undefined) return state.default ?? 0;
  return Object.hasOwn(state.variants, variant)
    ? (state.variants[variant] ?? 0)
    : 0;
}

function setCursor(
  state: ModelPoolState,
  variant: string | undefined,
  cursor: number,
): void {
  if (variant === undefined) {
    state.default = cursor;
    return;
  }

  Object.defineProperty(state.variants, variant, {
    configurable: true,
    enumerable: true,
    value: cursor,
    writable: true,
  });
}

async function writeState(
  statePath: string,
  state: ModelPoolState,
): Promise<void> {
  const stateDir = path.dirname(statePath);
  const temporaryPath = path.join(
    stateDir,
    `.${STATE_FILENAME}.${process.pid}.${randomUUID()}.tmp`,
  );

  try {
    await writeFile(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: "utf8",
      mode: FILE_MODE,
      flag: "wx",
    });
    await rename(temporaryPath, statePath);
  } catch (cause) {
    await rm(temporaryPath, {force: true}).catch(() => {});
    throw cause;
  }
}
