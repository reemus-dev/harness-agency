import {describe, expect, test, vi} from "vitest";
import type {Agent} from "../config.js";
import {createControlEndEvent} from "../session-control/protocol.js";
import {Subagent, SubagentStartupError} from "./subagent.js";
import {createSubagentTool} from "./tool.js";

const CONTINUATION_ID = "0123456789abcdef";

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

describe("subagent tool continuation guard", () => {
  test("keeps a fresh continuation reserved until child teardown finishes", async () => {
    let finishStop: (() => void) | undefined;
    const stop = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve;
        }),
    );
    const dir = `/tmp/${CONTINUATION_ID}`;
    const child = new Subagent(
      "/tmp/project",
      agent,
      agent.id,
      {
        continuationId: CONTINUATION_ID,
        invocation: 1,
        dir,
        promptPath: `${dir}/prompt-1.md`,
        sessionPath: `${dir}/session.jsonl`,
        endFilePath: `${dir}/end-1.json`,
        controlSocketPath: `/tmp/${CONTINUATION_ID}-1.sock`,
        stderrLogPath: `/tmp/${CONTINUATION_ID}-1.log`,
      },
      {cwd: "/tmp/project", command: "pi", argv: [], env: {}},
      {
        abort: () => Promise.resolve(),
        close: vi.fn(),
        status: () => Promise.reject(new Error("status unavailable")),
        waitForEnd: () =>
          Promise.resolve(
            createControlEndEvent({
              result: "completed",
              reason: "agent_completed",
              resultText: "done",
            }),
          ),
      },
      {
        ref: {kind: "herdr", tabId: "tab"},
        waitForExit: () => new Promise(() => {}),
        release() {},
        stop,
      },
    );
    const {definition} = createSubagentTool({
      agencyExtensionPath: "/tmp/agency.ts",
      getRuntime: () => ({
        sessionMode: {kind: "primary"},
        listSubagents: () => [agent],
        projectTrusted: true,
      }),
      createSubagent: () => Promise.resolve(child),
    });
    const context = {
      cwd: "/tmp/project",
      sessionManager: {
        getSessionId: () => "parent-session",
        getHeader: () => ({timestamp: "2026-07-12T00:00:00.000Z"}),
      },
    } as Parameters<typeof definition.execute>[4];

    const fresh = definition.execute(
      "fresh",
      {agentId: agent.id, prompt: "Review"},
      undefined,
      undefined,
      context,
    );
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());

    const duringStop = await definition.execute(
      "during-stop",
      {
        agentId: agent.id,
        prompt: "Continue",
        continuationId: CONTINUATION_ID,
      },
      undefined,
      undefined,
      context,
    );
    expect(duringStop.details).toMatchObject({
      status: "invalid_request",
      code: "subagent_continuation_active",
    });

    expect(duringStop.isError).toBe(true);

    finishStop?.();
    const completed = await fresh;
    expect(completed).toMatchObject({
      details: {status: "completed", continuationId: CONTINUATION_ID},
    });
  });

  test("rejects concurrent use and releases the continuation after failure", async () => {
    let rejectSpawn: ((cause: Error) => void) | undefined;
    const createSubagent = vi.fn(
      () =>
        new Promise<Subagent>((_resolve, reject) => {
          rejectSpawn = reject;
        }),
    );
    const {definition} = createSubagentTool({
      agencyExtensionPath: "/tmp/agency.ts",
      getRuntime: () => ({
        sessionMode: {kind: "primary"},
        listSubagents: () => [agent],
        projectTrusted: true,
      }),
      createSubagent,
    });
    const context = {
      cwd: "/tmp/project",
      sessionManager: {
        getSessionId: () => "parent-session",
        getHeader: () => ({timestamp: "2026-07-12T00:00:00.000Z"}),
      },
    } as Parameters<typeof definition.execute>[4];
    const params = {
      agentId: agent.id,
      prompt: "Recheck the fix",
      continuationId: CONTINUATION_ID,
    };

    const first = definition.execute(
      "first",
      params,
      undefined,
      undefined,
      context,
    );
    const concurrent = await definition.execute(
      "concurrent",
      params,
      undefined,
      undefined,
      context,
    );

    expect(concurrent.details).toMatchObject({
      status: "invalid_request",
      code: "subagent_continuation_active",
    });
    expect(createSubagent).toHaveBeenCalledTimes(1);

    rejectSpawn?.(startupError(2));
    const failed = await first;
    expect(failed).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: expect.stringContaining(
            `Continuation ID: ${CONTINUATION_ID}\n  - Invocation: 2`,
          ),
        },
      ],
      details: {
        status: "error",
        continuationId: CONTINUATION_ID,
        invocation: 2,
      },
    });

    const afterFailure = definition.execute(
      "after-failure",
      params,
      undefined,
      undefined,
      context,
    );
    await vi.waitFor(() => {
      expect(createSubagent).toHaveBeenCalledTimes(2);
    });
    rejectSpawn?.(startupError(3));
    await expect(afterFailure).resolves.toMatchObject({
      details: {status: "error"},
    });
  });
});

describe("subagent tool model selection", () => {
  const largeTarget = {
    model: "provider/large",
    thinking: "max",
    env: {PI_PERMISSION_BASH_MODE: "allow"},
  } as const;
  const variantAgent: Agent = {
    ...agent,
    settings: {
      ...agent.settings,
      models: [
        {model: "provider/small-a", thinking: "high", env: {}},
        {model: "provider/small-b", thinking: "high", env: {}},
      ],
      variants: {
        large: {
          description: "Use for difficult work",
          models: [largeTarget],
        },
      },
    },
  };

  test("allocates the requested variant for a new conversation", async () => {
    const allocateModelTarget = vi.fn(async () => largeTarget);
    const child = completedChild(variantAgent, 1);
    const createSubagent = vi.fn(async () => child);
    const {definition} = createSubagentTool({
      agencyExtensionPath: "/tmp/agency.ts",
      getRuntime: () => ({
        sessionMode: {kind: "primary"},
        listSubagents: () => [variantAgent],
        projectTrusted: true,
      }),
      allocateModelTarget,
      createSubagent,
    });

    await definition.execute(
      "variant",
      {
        agentId: variantAgent.id,
        variant: "large",
        prompt: "Review difficult code",
      },
      undefined,
      undefined,
      toolContext(definition),
    );

    expect(allocateModelTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        agentPath: variantAgent.path,
        models: [largeTarget],
        variant: "large",
      }),
    );
    expect(createSubagent).toHaveBeenCalledWith(
      expect.objectContaining({modelTarget: largeTarget, variant: "large"}),
    );
  });

  test("ignores variant selection when continuing a conversation", async () => {
    const allocateModelTarget = vi.fn();
    const child = completedChild(variantAgent, 2);
    const createSubagent = vi.fn(async () => child);
    const {definition} = createSubagentTool({
      agencyExtensionPath: "/tmp/agency.ts",
      getRuntime: () => ({
        sessionMode: {kind: "primary"},
        listSubagents: () => [variantAgent],
        projectTrusted: true,
      }),
      allocateModelTarget,
      createSubagent,
    });

    await definition.execute(
      "continuation",
      {
        agentId: variantAgent.id,
        continuationId: CONTINUATION_ID,
        variant: "does-not-exist",
        prompt: "Continue",
      },
      undefined,
      undefined,
      toolContext(definition),
    );

    expect(allocateModelTarget).not.toHaveBeenCalled();
    expect(createSubagent).toHaveBeenCalledWith(
      expect.objectContaining({
        continuationId: CONTINUATION_ID,
        modelTarget: undefined,
        variant: undefined,
      }),
    );
  });

  test("rejects an unknown variant only for a new conversation", async () => {
    const createSubagent = vi.fn();
    const {definition} = createSubagentTool({
      agencyExtensionPath: "/tmp/agency.ts",
      getRuntime: () => ({
        sessionMode: {kind: "primary"},
        listSubagents: () => [variantAgent],
        projectTrusted: true,
      }),
      createSubagent,
    });

    const result = await definition.execute(
      "unknown",
      {
        agentId: variantAgent.id,
        variant: "missing",
        prompt: "Review",
      },
      undefined,
      undefined,
      toolContext(definition),
    );

    expect(result.details).toMatchObject({
      status: "invalid_request",
      code: "subagent_variant_not_found",
    });
    expect(createSubagent).not.toHaveBeenCalled();
  });
});

function completedChild(selectedAgent: Agent, invocation: number): Subagent {
  const dir = `/tmp/${CONTINUATION_ID}`;
  return new Subagent(
    "/tmp/project",
    selectedAgent,
    selectedAgent.id,
    {
      continuationId: CONTINUATION_ID,
      invocation,
      dir,
      promptPath: `${dir}/prompt-${invocation}.md`,
      sessionPath: `${dir}/session.jsonl`,
      endFilePath: `${dir}/end-${invocation}.json`,
      controlSocketPath: `/tmp/${CONTINUATION_ID}-${invocation}.sock`,
      stderrLogPath: `/tmp/${CONTINUATION_ID}-${invocation}.log`,
    },
    {cwd: "/tmp/project", command: "pi", argv: [], env: {}},
    {
      abort: async () => {},
      close: vi.fn(),
      status: async () => {
        throw new Error("status unavailable");
      },
      waitForEnd: async () =>
        createControlEndEvent({
          result: "completed",
          reason: "agent_completed",
          resultText: "done",
        }),
    },
    {
      ref: {kind: "herdr", tabId: "tab"},
      waitForExit: () => new Promise(() => {}),
      release() {},
      stop: async () => {},
    },
  );
}

function toolContext(
  definition: ReturnType<typeof createSubagentTool>["definition"],
) {
  return {
    cwd: "/tmp/project",
    sessionManager: {
      getSessionId: () => "parent-session",
      getHeader: () => ({timestamp: "2026-07-12T00:00:00.000Z"}),
    },
  } as Parameters<typeof definition.execute>[4];
}

function startupError(invocation: number): SubagentStartupError {
  const dir = `/tmp/${CONTINUATION_ID}`;
  return new SubagentStartupError(new Error("launch failed"), {
    continuationId: CONTINUATION_ID,
    invocation,
    dir,
    promptPath: `${dir}/prompt-${invocation}.md`,
    sessionPath: `${dir}/session.jsonl`,
    endFilePath: `${dir}/end-${invocation}.json`,
    controlSocketPath: `/tmp/${CONTINUATION_ID}-${invocation}.sock`,
    stderrLogPath: `/tmp/${CONTINUATION_ID}-${invocation}.log`,
  });
}
