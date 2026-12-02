import {describe, expect, test, vi} from "vitest";
import type {Api, Model} from "@earendil-works/pi-ai";
import type {
  ExtensionContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
  type AgencyConfig,
  type Agent,
  PiAgentSettingsSchema,
} from "../config.js";
import type {AgentRuntime} from "../session/runtime.js";
import {createPrimaryMode} from "./primary-activation.js";

describe("primary agent activation", () => {
  test("the environment selection overrides the persisted selection without persisting", async () => {
    const requested = catalogAgent("general-v1", "all");
    const persisted = catalogAgent("planner", "primary");
    const {ctx} = fakeContext("planner");
    const {runtime, setAgent} = fakeRuntime({
      agents: [requested, persisted],
    });

    await createPrimaryMode({
      kind: "primary",
      agentId: "general-v1",
    }).activate(runtime, ctx);

    expect(setAgent).toHaveBeenCalledOnce();
    expect(setAgent).toHaveBeenCalledWith({
      ctx,
      agent: requested,
      persist: false,
    });
  });

  test.each([
    {name: "reload", reason: "reload", hasMessages: false},
    {name: "resume", reason: "resume", hasMessages: false},
    {name: "fork", reason: "fork", hasMessages: false},
    {name: "cold restart", reason: "startup", hasMessages: true},
  ] as const)(
    "preserves Pi's restored model and thinking on $name",
    async ({reason, hasMessages}) => {
      const fallback = catalogAgent("planner", "primary");
      const {ctx} = fakeContext(undefined, undefined, hasMessages);
      const {runtime, setAgent} = fakeRuntime({
        agents: [fallback],
        defaultAgent: fallback,
      });

      await createPrimaryMode({kind: "primary"}, reason).activate(runtime, ctx);

      expect(setAgent).toHaveBeenCalledWith({
        ctx,
        agent: fallback,
        persist: false,
        modelThinking: "preserve",
      });
    },
  );

  test("an unavailable environment selection warns and falls through to the persisted selection", async () => {
    const persisted = catalogAgent("planner", "primary");
    const {ctx, notify} = fakeContext("planner");
    const {runtime, setAgent} = fakeRuntime({agents: [persisted]});

    await createPrimaryMode({kind: "primary", agentId: "missing"}).activate(
      runtime,
      ctx,
    );

    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining("AGENCY_AGENT_ID: missing"),
      "warning",
    );
    expect(setAgent).toHaveBeenCalledWith({
      ctx,
      agent: persisted,
      persist: false,
    });
  });

  test.each([
    {
      name: "model only",
      startupCli: {model: "anthropic/claude"},
      activeModel: model("anthropic", "claude"),
      expected: {model: true},
    },
    {
      name: "thinking only",
      startupCli: {thinking: "high" as const},
      activeModel: model("anthropic", "claude"),
      expected: {model: false, thinking: "high"},
    },
    {
      name: "model thinking shorthand",
      startupCli: {model: "anthropic/claude:high"},
      activeModel: model("anthropic", "claude"),
      expected: {model: true, thinking: "high"},
    },
    {
      name: "literal model id ending in a thinking level",
      startupCli: {model: "anthropic/claude:high"},
      activeModel: model("anthropic", "claude:high"),
      expected: {model: true},
    },
    {
      name: "provider-qualified fuzzy literal model match",
      startupCli: {model: "custom/model:high"},
      activeModel: model("custom", "prefix-model:high"),
      expected: {model: true},
    },
  ])("passes $name startup overrides to agent activation", async (scenario) => {
    const fallback = catalogAgent("planner", "primary");
    const {ctx} = fakeContext(undefined, scenario.activeModel);
    const {runtime, setAgent} = fakeRuntime({
      agents: [fallback],
      defaultAgent: fallback,
    });

    await createPrimaryMode({
      kind: "primary",
      startupCli: scenario.startupCli,
    }).activate(runtime, ctx);

    expect(setAgent).toHaveBeenCalledWith({
      ctx,
      agent: fallback,
      persist: false,
      modelThinking: scenario.expected,
    });
  });

  test("a subagent-only environment selection warns and falls through to the configured default", async () => {
    const requested = catalogAgent("scout", "subagent");
    const fallback = catalogAgent("planner", "primary");
    const {ctx, notify} = fakeContext();
    const {runtime, setAgent} = fakeRuntime({
      agents: [requested, fallback],
      defaultAgent: fallback,
    });

    await createPrimaryMode({kind: "primary", agentId: "scout"}).activate(
      runtime,
      ctx,
    );

    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining("AGENCY_AGENT_ID: scout"),
      "warning",
    );
    expect(setAgent).toHaveBeenCalledWith({
      ctx,
      agent: fallback,
      persist: false,
    });
  });
});

function catalogAgent(id: string, mode: "primary" | "subagent" | "all"): Agent {
  return {
    id,
    path: `/agents/${id}.md`,
    scope: "global",
    settings: {
      mode,
      metadata: {},
      ...PiAgentSettingsSchema.parse({
        models: [{model: "default", thinking: "default"}],
      }),
    },
    promptTemplate: id,
  };
}

function fakeRuntime(options: {
  agents: readonly Agent[];
  defaultAgent?: Agent;
}) {
  const setAgent = vi.fn(async () => {});
  const config = {agents: options.agents} as AgencyConfig;
  const runtime = {
    config,
    getDefaultAgent: () => options.defaultAgent,
    getDefaultAgentId: () => options.defaultAgent?.id,
    setAgent,
  } as unknown as AgentRuntime;

  return {runtime, setAgent};
}

function fakeContext(
  agentId?: string,
  activeModel: Model<Api> = model("anthropic", "default"),
  hasMessages = false,
) {
  const notify = vi.fn();
  const branch: SessionEntry[] = agentId ? [selectionEntry(agentId)] : [];
  if (hasMessages) {
    branch.push(contextEntry(branch.at(-1)?.id ?? null));
  }
  const ctx = {
    model: activeModel,
    sessionManager: {getBranch: () => branch},
    ui: {notify},
  } as unknown as ExtensionContext;

  return {ctx, notify};
}

function model(provider: string, id: string): Model<Api> {
  return {
    id,
    provider,
    name: `${provider}/${id}`,
    api: "test-api",
    baseUrl: "https://example.test",
  } as Model<Api>;
}

function selectionEntry(agentId: string): SessionEntry {
  return {
    type: "custom",
    id: "selection",
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    customType: "agency:active-agent",
    data: {v: 1, agentId},
  };
}

function contextEntry(parentId: string | null): SessionEntry {
  return {
    type: "custom_message",
    id: "message",
    parentId,
    timestamp: "2026-01-01T00:00:01.000Z",
    customType: "test:existing-context",
    content: "Existing context",
    display: false,
  };
}
