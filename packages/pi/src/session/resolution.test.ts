import path from "node:path";
import {describe, expect, test} from "vitest";
import type {Api, Model} from "@earendil-works/pi-ai";
import type {Skill, ToolInfo} from "@earendil-works/pi-coding-agent";
import {
  resolveModel,
  resolveSkills,
  resolveThinking,
  resolveTools,
} from "./resolution.js";

describe("resolveTools", () => {
  test("includes registered tools into the current set and lets exclusions win", () => {
    expect(
      resolveTools({
        selectors: {
          include: ["web_*", "bash", "unknown"],
          exclude: ["bash", "web_search", "unknown"],
        },
        activeTools: ["read", "bash"],
        allTools: [
          tool("read"),
          tool("bash"),
          {...tool("web_fetch"), exposure: "deferred"},
          tool("web_search"),
        ],
      }),
    ).toEqual({
      tools: ["read", "web_fetch"],
      warning: {kind: "unmatched-tools", selectors: ["unknown"]},
    });
    expect(
      resolveTools({
        selectors: {include: ["*"], exclude: ["bash"]},
        activeTools: [],
        allTools: [tool("read"), tool("bash")],
      }).tools,
    ).toEqual(["read"]);
  });
  test("keeps active tools when modifiers are omitted or empty", () => {
    const activeTools = ["read", "grep"];
    const allTools = [tool("read"), tool("grep"), tool("bash")];

    for (const selectors of [undefined, {}] as const) {
      expect(resolveTools({selectors, activeTools, allTools})).toEqual({
        tools: ["read", "grep"],
        warning: null,
      });
    }
  });

  test("a wildcard include selects every registered tool", () => {
    expect(
      resolveTools({
        selectors: {include: ["*"]},
        activeTools: ["read"],
        allTools: [tool("read"), tool("grep"), tool("bash")],
      }),
    ).toEqual({tools: ["read", "grep", "bash"], warning: null});
  });

  test("a wildcard exclusion removes all active declarations", () => {
    expect(
      resolveTools({
        selectors: {exclude: ["*"]},
        activeTools: ["read", "grep"],
        allTools: [tool("read"), tool("grep")],
      }),
    ).toEqual({tools: [], warning: null});
  });

  test("resolves selectors while warning only for unmatched ones", () => {
    const resolved = resolveTools({
      selectors: {include: ["read", "web_*", "missing"]},
      activeTools: ["bash"],
      allTools: [
        tool("read"),
        tool("web_fetch"),
        tool("web_search"),
        tool("bash"),
      ],
    });

    expect(resolved.tools).toHaveLength(4);
    expect(resolved.tools).toEqual(
      expect.arrayContaining(["bash", "read", "web_fetch", "web_search"]),
    );
    expect(resolved.warning).toEqual({
      kind: "unmatched-tools",
      selectors: ["missing"],
    });
  });
});

describe("resolveModel", () => {
  const defaultModel = model("anthropic", "claude");

  test("keeps the default model for the default target", () => {
    expect(
      resolveModel({
        modelId: "default",
        models: [defaultModel],
        defaultModel,
      }),
    ).toEqual({model: defaultModel, warning: null});
  });

  test("resolves a provider/model id from the registry", () => {
    const openRouterModel = model("openrouter", "anthropic/claude-sonnet");

    expect(
      resolveModel({
        modelId: "openrouter/anthropic/claude-sonnet",
        models: [defaultModel, openRouterModel],
        defaultModel,
      }),
    ).toEqual({model: openRouterModel, warning: null});
  });

  test("falls back to the default and warns when the id is unavailable", () => {
    expect(
      resolveModel({
        modelId: "openrouter/missing",
        models: [defaultModel],
        defaultModel,
      }),
    ).toEqual({
      model: defaultModel,
      warning: {kind: "unavailable-model", modelId: "openrouter/missing"},
    });
  });
});

describe("resolveThinking", () => {
  test("keeps the default level for the default target", () => {
    expect(
      resolveThinking({thinking: "default", defaultThinking: "high"}),
    ).toBe("high");
  });

  test("uses the explicit level when set", () => {
    expect(
      resolveThinking({thinking: "minimal", defaultThinking: "high"}),
    ).toBe("minimal");
  });
});

describe("resolveSkills", () => {
  test("default and all select loaded skills, with exclusions overriding includes", () => {
    const availableSkills = [skill("author-review"), skill("planning")];
    for (const base of ["default", "all"] as const) {
      expect(
        resolveSkills({
          selectors: {base, include: ["author-*"], exclude: ["author-*"]},
          availableSkills,
          cwd: "/project",
        }),
      ).toEqual([availableSkills[1]]);
    }
  });
  test("explicit empty selection disables all skills", () => {
    expect(
      resolveSkills({
        selectors: {base: "none"},
        availableSkills: [skill("planning"), skill("review")],
        cwd: "/project",
      }),
    ).toEqual([]);
  });

  test("resolves skills from 'all', name globs, and cwd-relative paths", () => {
    const cwd = "/project";
    const author = skill("author-review");
    const planner = skill("planning");
    const localReview = skill(
      "local-review",
      path.join(cwd, ".agents", "skills", "local-review", "SKILL.md"),
    );
    const availableSkills = [author, planner, localReview];

    expect(resolveSkills({selectors: undefined, availableSkills, cwd})).toEqual(
      availableSkills,
    );
    expect(
      resolveSkills({selectors: {base: "all"}, availableSkills, cwd}),
    ).toEqual(availableSkills);

    const selectedSkills = resolveSkills({
      selectors: {
        base: "none",
        include: [
          "author-*",
          ".agents/skills/local-review/SKILL.md",
          "missing",
        ],
      },
      availableSkills,
      cwd,
    });

    expect(selectedSkills).toHaveLength(2);
    expect(selectedSkills).toEqual(
      expect.arrayContaining([author, localReview]),
    );
  });
});

function model(provider: string, id: string): Model<Api> {
  return {
    id,
    provider,
    name: `${provider}/${id}`,
    api: "test-api",
    baseUrl: "https://example.test",
    reasoning: true,
    input: ["text"],
    cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
    contextWindow: 100_000,
    maxTokens: 8000,
  };
}

function tool(name: string): ToolInfo {
  return {
    name,
    exposure: "direct",
    description: `${name} tool`,
    parameters: {type: "object", properties: {}},
    promptGuidelines: [],
    sourceInfo: {
      path: `/tools/${name}.ts`,
      source: "test",
      scope: "project",
      origin: "top-level",
    },
  };
}

function skill(name: string, filePath = `/skills/${name}/SKILL.md`): Skill {
  return {
    name,
    description: `${name} skill`,
    filePath,
    baseDir: path.dirname(filePath),
    disableModelInvocation: false,
    sourceInfo: {
      path: filePath,
      source: "test",
      scope: "project",
      origin: "top-level",
    },
  };
}
