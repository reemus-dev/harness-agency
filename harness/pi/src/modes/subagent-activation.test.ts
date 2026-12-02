import {describe, expect, test} from "vitest";
import type {InvalidAgent} from "@reemus/harness-agency-core";
import {
  type AgencyConfig,
  type Agent,
  PiAgentSettingsSchema,
} from "../config.js";
import {resolveSubagentModeAgent} from "./subagent-activation.js";

describe("resolveSubagentAgent", () => {
  test("resolves an id against the catalog", () => {
    const scout = catalogAgent({id: "scout", mode: "subagent"});
    const config = fakeConfig({agents: [scout]});

    expect(resolveSubagentModeAgent({agentId: "scout", config})).toEqual({
      ok: true,
      agent: scout,
    });
  });

  test("surfaces the parse reason when the id matches an invalid catalog agent", () => {
    const config = fakeConfig({
      invalidAgents: [
        {
          id: "scout",
          path: "/p/scout.md",
          scope: "project",
          reason: "No agent settings found for prompt: /p/scout.md",
        },
      ],
    });

    expect(resolveSubagentModeAgent({agentId: "scout", config})).toEqual({
      ok: false,
      reason:
        "definition found but invalid: No agent settings found for prompt: /p/scout.md",
    });
  });

  test("reports unknown ids as not found", () => {
    expect(
      resolveSubagentModeAgent({agentId: "ghost", config: fakeConfig()}),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining("not found"),
    });
  });

  test("rejects primary-only agents", () => {
    const primary = catalogAgent({id: "captain", mode: "primary"});
    const config = fakeConfig({agents: [primary]});

    expect(
      resolveSubagentModeAgent({agentId: "captain", config}),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining("primary-only"),
    });
  });
});

function catalogAgent(params: {
  id: string;
  mode: "primary" | "subagent" | "all";
}): Agent {
  return {
    id: params.id,
    path: `/home/u/.agents/agency/agents/${params.id}.md`,
    scope: "global",
    settings: {
      mode: params.mode,
      metadata: {},
      ...PiAgentSettingsSchema.parse({
        models: [{model: "default", thinking: "default"}],
      }),
    },
    promptTemplate: "x",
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

function fakeConfig(
  overrides: {
    agents?: readonly Agent[];
    invalidAgents?: readonly InvalidAgent[];
  } = {},
): AgencyConfig {
  return {
    settings: {},
    agents: overrides.agents ?? [],
    disabledAgents: [],
    invalidAgents: overrides.invalidAgents ?? [],
    agentOverrides: [],
    dirs: {global: dir("global"), project: dir("project")},
  };
}
