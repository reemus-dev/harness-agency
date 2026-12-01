import {describe, expect, test, vi} from "vitest";
import type {ThinkingLevel} from "@earendil-works/pi-agent-core";
import type {Api, Model} from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";
import {loadAgencyConfig} from "../agent/config.js";
import type {AgencyConfig, Agent} from "../agent/types.js";
import {AgentSettingsSchema} from "../agent/types.js";
import type {AgencyMode} from "./mode.js";
import {AgentRuntime} from "./runtime.js";

vi.mock("../utils/pi-settings.js", () => ({
  readPiAgentDefaults: vi.fn(async () => {}),
}));
vi.mock("../agent/config.js", () => ({loadAgencyConfig: vi.fn()}));
vi.mock("../utils/filesystem.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/filesystem.js")>()),
  readdirIfExists: vi.fn(async () => []),
}));

describe("AgentRuntime", () => {
  test("a startup model override preserves the live model and applies agent thinking", async () => {
    const cliModel = model("anthropic", "cli-model");
    const profileModel = model("openrouter", "profile-model");
    const setModel = vi.fn(async () => true);
    const setThinkingLevel = vi.fn();
    const runtime = await createRuntime({
      mode: primaryMode(),
      pi: fakePi({setModel, setThinkingLevel}),
    });

    await runtime.setAgent({
      ctx: fakeCtx({models: [cliModel, profileModel], activeModel: cliModel}),
      agent: agent({
        mode: "primary",
        models: [{model: "openrouter/profile-model", thinking: "high"}],
      }),
      persist: false,
      modelThinking: {model: true},
    });

    expect(setModel).not.toHaveBeenCalled();
    expect(setThinkingLevel).toHaveBeenCalledWith("high");
  });

  test("restored activation preserves model and thinking while applying tools", async () => {
    const activeModel = model("anthropic", "active-model");
    const profileModel = model("openrouter", "profile-model");
    const setModel = vi.fn(async () => true);
    const setThinkingLevel = vi.fn();
    const setActiveTools = vi.fn();
    const runtime = await createRuntime({
      mode: primaryMode(),
      pi: fakePi({setModel, setThinkingLevel, setActiveTools}),
    });
    const activeAgent = agent({
      mode: "primary",
      models: [{model: "openrouter/profile-model", thinking: "high"}],
      tools: {include: ["read"], exclude: ["grep", "ba*"]},
    });

    await runtime.setAgent({
      ctx: fakeCtx({models: [activeModel, profileModel], activeModel}),
      agent: activeAgent,
      persist: false,
      modelThinking: "preserve",
    });

    expect(setModel).not.toHaveBeenCalled();
    expect(setThinkingLevel).not.toHaveBeenCalled();
    expect(setActiveTools).toHaveBeenCalledWith(["read"]);
    expect(runtime.getActiveAgent()).toBe(activeAgent);
  });

  test("a startup thinking override is restored after applying the agent model", async () => {
    const cliModel = model("anthropic", "cli-model");
    const profileModel = model("openrouter", "profile-model");
    let thinking = "high" as ThinkingLevel;
    const setModel = vi.fn(async () => {
      thinking = "medium";
      return true;
    });
    const setThinkingLevel = vi.fn((level: ThinkingLevel) => {
      thinking = level;
    });
    const runtime = await createRuntime({
      mode: primaryMode(),
      pi: fakePi({
        getThinkingLevel: () => thinking,
        setModel,
        setThinkingLevel,
      }),
    });

    await runtime.setAgent({
      ctx: fakeCtx({models: [cliModel, profileModel], activeModel: cliModel}),
      agent: agent({
        mode: "primary",
        models: [{model: "openrouter/profile-model", thinking: "low"}],
        tools: {},
      }),
      persist: false,
      modelThinking: {model: false, thinking: "high"},
    });

    expect(setModel).toHaveBeenCalledWith(profileModel);
    expect(setThinkingLevel).toHaveBeenCalledWith("high");
    expect(thinking).toBe("high");
  });

  test("subagent mode does not apply model or thinking through persistent Pi setters", async () => {
    const configuredModel = model("opencode-go", "deepseek-v4-flash");
    const setModel = vi.fn(async () => true);
    const setThinkingLevel = vi.fn();
    const setActiveTools = vi.fn();
    const runtime = await createRuntime({
      mode: subagentMode(),
      pi: fakePi({setModel, setThinkingLevel, setActiveTools}),
    });

    await runtime.setAgent({
      ctx: fakeCtx({models: [configuredModel]}),
      agent: agent({
        models: [
          {model: "opencode-go/deepseek-v4-flash", thinking: "high"},
          {model: "ignored/secondary", thinking: "max"},
        ],
        variants: {
          large: {
            description: "Use for difficult work",
            models: [{model: "ignored/variant", thinking: "max"}],
          },
        },
        tools: {include: ["read", "grep"]},
      }),
      persist: false,
    });

    expect(setModel).not.toHaveBeenCalled();
    expect(setThinkingLevel).not.toHaveBeenCalled();
    expect(setActiveTools).toHaveBeenCalledWith(["read", "grep", "bash"]);
  });
});

async function createRuntime(params: {mode: AgencyMode; pi: ExtensionAPI}) {
  vi.mocked(loadAgencyConfig).mockResolvedValue(fakeConfig());
  return AgentRuntime.create({...params, ctx: fakeCtx({models: []})});
}

function fakePi(overrides: {
  getThinkingLevel?: ExtensionAPI["getThinkingLevel"];
  setModel?: ExtensionAPI["setModel"];
  setThinkingLevel?: ExtensionAPI["setThinkingLevel"];
  setActiveTools?: ExtensionAPI["setActiveTools"];
}): ExtensionAPI {
  return {
    ...overrides,
    appendEntry: vi.fn(),
    getActiveTools: () => ["read", "grep", "bash"],
    getThinkingLevel: overrides.getThinkingLevel ?? (() => "medium"),
    getAllTools: () => tools(["read", "grep", "bash"]),
    setModel: overrides.setModel ?? vi.fn(async () => true),
    setThinkingLevel: overrides.setThinkingLevel ?? vi.fn(),
    setActiveTools: overrides.setActiveTools ?? vi.fn(),
  } as unknown as ExtensionAPI;
}

function fakeCtx(params: {
  models: readonly Model<Api>[];
  activeModel?: Model<Api>;
}): ExtensionContext {
  return {
    cwd: "/project",
    model: params.activeModel ?? params.models[0],
    sessionManager: {getBranch: () => []},
    modelRegistry: {
      getAll: () => params.models,
    },
    ui: {
      notify: vi.fn(),
      setStatus: vi.fn(),
      theme: {
        bold: (text: string) => text,
      },
    },
  } as unknown as ExtensionContext;
}

function primaryMode(): AgencyMode {
  return {
    kind: "primary",
    activate: vi.fn(async () => {}),
    reapply: vi.fn(async () => "applied" as const),
  };
}

function subagentMode(): AgencyMode {
  return {
    kind: "subagent",
    agentId: "scout",
    parentSessionId: "parent-session",
    controlSocketPath: undefined,
    endFilePath: undefined,
    activate: vi.fn(async () => {}),
    reapply: vi.fn(async () => "applied" as const),
  };
}

function dir(scope: "global" | "project") {
  return {
    scope,
    path: `/${scope}/.agents/agency`,
    agentsPath: `/${scope}/.agents/agency/agents`,
    templatesPath: `/${scope}/.agents/agency/templates`,
  };
}

function fakeConfig(): AgencyConfig {
  return {
    settings: {},
    agents: [],
    disabledAgents: [],
    invalidAgents: [],
    agentOverrides: [],
    dirs: {global: dir("global"), project: dir("project")},
  };
}

function agent(settings: {
  mode?: "primary" | "subagent" | "all";
  models: readonly {model: string; thinking: ThinkingLevel}[];
  variants?: Record<
    string,
    {
      description: string;
      models: readonly {model: string; thinking: ThinkingLevel}[];
    }
  >;
  tools?: Agent["settings"]["tools"];
}): Agent {
  return {
    id: "scout",
    path: "/agents/scout.md",
    scope: "project",
    settings: AgentSettingsSchema.parse({
      mode: "subagent",
      ...settings,
    }),
    promptTemplate: "Scout the codebase",
  };
}

function tools(names: readonly string[]): ToolInfo[] {
  return names.map((name) => ({name})) as ToolInfo[];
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
