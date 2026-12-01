import {mkdir, mkdtemp, readFile, realpath, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
} from "@earendil-works/pi-coding-agent";
import type {Agent} from "@reemus/harness-agency-core";
import type {Subagent} from "./subagent.js";
import {
  createCompletedSubagentResult,
  createRunningSubagentToolResult,
} from "./tool-result.js";

const tempDirs = new Set<string>();

const agent: Agent = {
  id: "reviewer",
  path: "/tmp/reviewer.md",
  scope: "project",
  settings: {
    mode: "subagent",
    models: [{model: "default", thinking: "default", env: {}}],
    variants: {},
    extensions: {base: "default"},
    flags: [],
    env: {},
    metadata: {},
  },
  promptTemplate: "Review the code",
};

afterEach(async () => {
  const dirs = [...tempDirs];
  tempDirs.clear();
  await Promise.allSettled(
    dirs.map((dir) => rm(dir, {recursive: true, force: true})),
  );
});

describe("subagent tool results", () => {
  test("reports continuation identity and invocation while running", () => {
    const result = createRunningSubagentToolResult(subagent("/tmp/run", 2));

    expect(result.details).toMatchObject({
      status: "running",
      agentId: "reviewer",
      continuationId: "0123456789abcdef",
      invocation: 2,
      sessionPath: "/tmp/run/session.jsonl",
      variant: "large",
      model: "provider/model",
      thinking: "max",
    });
  });

  test("exposes continuation identity to the model on completion", async () => {
    const result = await createCompletedSubagentResult(
      subagent("/tmp/run", 2),
      {status: "completed", resultText: "Review ready"},
    );

    expect(result.content).toEqual([
      {
        type: "text",
        text: "Review ready\n\n---\nContinuation ID: 0123456789abcdef\nInvocation: 2",
      },
    ]);
  });

  test.each([
    {
      limit: "lines",
      response: Array.from(
        {length: DEFAULT_MAX_LINES + 1},
        (_, index) => `line ${index}`,
      ).join("\n"),
    },
    {limit: "bytes", response: "x".repeat(DEFAULT_MAX_BYTES + 1)},
  ])(
    "writes output exceeding $limit to the numbered response file",
    async ({response}) => {
      const root = await realpath(tmpdir());
      const dir = await mkdtemp(path.join(root, "agency-result-"));
      tempDirs.add(dir);
      await mkdir(dir, {recursive: true});
      const result = await createCompletedSubagentResult(subagent(dir, 3), {
        status: "completed",
        resultText: response,
      });
      const responsePath = path.join(dir, "response-3.md");

      expect(result.details).toMatchObject({
        status: "completed",
        continuationId: "0123456789abcdef",
        invocation: 3,
        responsePath,
      });
      expect(result.content).toEqual([
        {
          type: "text",
          text: expect.stringContaining(
            "Continuation ID: 0123456789abcdef\n  - Invocation: 3",
          ),
        },
      ]);
      expect(result.content[0]).not.toEqual({
        type: "text",
        text: expect.stringContaining(response),
      });
      await expect(readFile(responsePath, "utf8")).resolves.toBe(response);
    },
  );
});

function subagent(dir: string, invocation: number): Subagent {
  return {
    agent,
    variant: "large",
    modelTarget: {model: "provider/model", thinking: "max", env: {}},
    details: {
      continuationId: "0123456789abcdef",
      invocation,
      dir,
      promptPath: path.join(dir, `prompt-${invocation}.md`),
      sessionPath: path.join(dir, "session.jsonl"),
      controlSocketPath: `/tmp/0123456789abcdef-${invocation}.sock`,
      stderrLogPath: `/tmp/0123456789abcdef-${invocation}.log`,
    },
  } as Subagent;
}
