import {mkdtemp, readFile, rm, stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import type {AgentModelTarget} from "../config.js";
import {allocateModelTarget, modelPoolStatePath} from "./model-pool.js";

const tempDirs: string[] = [];
const agentPath = "/Users/test/.agents/agency/agents/reviewer.md";
const models = [
  {model: "provider/model-a", thinking: "high", env: {REGION: "a"}},
  {model: "provider/model-b", thinking: "max", env: {REGION: "b"}},
] satisfies [AgentModelTarget, ...AgentModelTarget[]];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {recursive: true, force: true})),
  );
});

describe("allocateModelTarget", () => {
  test("round-robins a pool and persists its next cursor", async () => {
    const agencyDir = await tempAgencyDir();

    await expect(allocate({agencyDir})).resolves.toEqual(models[0]);
    await expect(allocate({agencyDir})).resolves.toEqual(models[1]);
    await expect(allocate({agencyDir})).resolves.toEqual(models[0]);

    const statePath = modelPoolStatePath(agentPath, agencyDir);
    const state = JSON.parse(await readFile(statePath, "utf8")) as unknown;
    expect(state).toEqual({default: 1, variants: {}});
    expect((await stat(path.dirname(statePath))).mode & 0o077).toBe(0);
  });

  test("coordinates concurrent allocators through shared state", async () => {
    const agencyDir = await tempAgencyDir();

    const allocated = await Promise.all(
      Array.from({length: 8}, () => allocate({agencyDir})),
    );

    expect(
      allocated.filter((target) => target.model.endsWith("model-a")),
    ).toHaveLength(4);
    expect(
      allocated.filter((target) => target.model.endsWith("model-b")),
    ).toHaveLength(4);
  });

  test("keeps default and variant cursors independent", async () => {
    const agencyDir = await tempAgencyDir();

    await expect(allocate({agencyDir, variant: "large"})).resolves.toEqual(
      models[0],
    );
    await expect(allocate({agencyDir})).resolves.toEqual(models[0]);

    const state = JSON.parse(
      await readFile(modelPoolStatePath(agentPath, agencyDir), "utf8"),
    ) as unknown;
    expect(state).toEqual({default: 1, variants: {large: 1}});
  });

  test("does not create state for a single target", async () => {
    const agencyDir = await tempAgencyDir();
    const [target] = models;

    await expect(
      allocateModelTarget({agentPath, agencyDir, models: [target]}),
    ).resolves.toBe(target);
    await expect(
      stat(modelPoolStatePath(agentPath, agencyDir)),
    ).rejects.toThrow();
  });

  test("uses the readable absolute-path slug", async () => {
    const agencyDir = await tempAgencyDir();

    expect(modelPoolStatePath(agentPath, agencyDir)).toBe(
      path.join(
        agencyDir,
        "state",
        "--Users-test-.agents-agency-agents-reviewer.md--",
        "round-robin.json",
      ),
    );
  });
});

async function allocate(options: {agencyDir: string; variant?: string}) {
  return allocateModelTarget({agentPath, models, ...options});
}

async function tempAgencyDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "agency-pool-"));
  tempDirs.push(dir);
  return dir;
}
