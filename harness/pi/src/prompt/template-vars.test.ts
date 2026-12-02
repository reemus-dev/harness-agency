import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import type {Api, Model} from "@earendil-works/pi-ai";
import type {
  BuildSystemPromptOptions,
  Skill,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";
import {
  type AgencyConfigDir,
  type AgencyConfigScope,
  createPromptRenderer,
} from "@reemus/harness-agency-core";
import {
  type AgencyConfig,
  type Agent,
  PiAgentSettingsSchema,
} from "../config.js";
import {buildTemplateVars} from "./template-vars.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("agent prompt template variables", () => {
  test("renders the nullable parent session id", async () => {
    const config = await tempConfig();
    const template =
      "{{% if parentSessionId %}}{{# parentSessionId #}}{{% else %}}none{{% endif %}}";

    await expect(
      render(config, template, {parentSessionId: "parent-session"}),
    ).resolves.toBe("parent-session");
    await expect(render(config, template)).resolves.toBe("none");
  });

  test("conditionals on absent optional variables render empty", async () => {
    const config = await tempConfig();
    const template =
      "{{% if customSystemPrompt %}}custom: {{# customSystemPrompt #}}{{% endif %}}ok";

    await expect(render(config, template)).resolves.toBe("ok");
  });

  test("renders selected model-invocable skills as escaped XML", async () => {
    const config = await tempConfig();
    const invocableSkill = skill({
      name: "review & plan",
      description: "Use <carefully>",
      filePath: "/skills/review&plan/SKILL.md",
    });
    const manualOnlySkill = skill({
      name: "manual-only",
      description: "Do not show",
      filePath: "/skills/manual-only/SKILL.md",
      disableModelInvocation: true,
    });
    const selectedSkills = [invocableSkill, manualOnlySkill];

    const skillsXml = await render(config, "{{# skillsXml #}}", {
      selectedSkills,
    });

    expect(skillsXml).toContain('name="review &amp; plan"');
    expect(skillsXml).toContain("Use &lt;carefully&gt;");
    expect(skillsXml).toContain("/skills/review&amp;plan/SKILL.md");
    expect(skillsXml).not.toContain("manual-only");
    expect(skillsXml).not.toContain("Do not show");

    const noInvocableSkills = await render(config, "Base{{# skillsXml #}}", {
      selectedSkills: [manualOnlySkill],
    });

    expect(noInvocableSkills).toBe("Base");
  });

  test("renders spawnable subagents as structured data and XML", async () => {
    const config = await tempConfig({
      agents: [
        agent("scout", {
          name: "Scout & Search",
          description: "Find <facts>",
          mode: "subagent",
          scope: "project",
          variants: {
            "large&careful": {
              description: "Use for <difficult> work",
              models: [{model: "provider/large", thinking: "max", env: {}}],
            },
          },
        }),
        agent("reviewer", {mode: "all", scope: "global"}),
      ],
    });

    const output = await render(
      config,
      [
        "ids:{{% for subagent in subagents %}} {{# subagent.id #}}{{% endfor %}}",
        "{{# subagentsXml #}}",
      ].join("\n"),
    );

    expect(output).toContain("ids: reviewer scout");
    expect(output).toContain('id="reviewer"');
    expect(output).toContain('id="scout"');
    expect(output).toContain('scope="project"');
    expect(output).toContain('scope="global"');
    expect(output).toContain("Scout &amp; Search");
    expect(output).toContain("Find &lt;facts&gt;");
    expect(output).toContain("large&amp;careful");
    expect(output).toContain("Use for &lt;difficult&gt; work");
    expect(output).not.toContain("<name></name>");
    expect(output).not.toContain("<description></description>");

    await expect(
      render(await tempConfig(), "Base{{# subagentsXml #}}"),
    ).resolves.toBe("Base");
  });

  test("renders full and selected tool guidance and prompt guidelines", async () => {
    const config = await tempConfig();
    const template = [
      "model: {{# modelProvider #}}/{{# modelId #}}",
      "tools: {{# toolsSelected | join: ', ' #}}",
      "{{% for tool in toolGuidelines %}}{{# tool[0] #}}: {{# tool[1] | join: ' / ' #}}\n{{% endfor %}}",
      "read guidelines: {{# toolGuidelines.read | join: ' / ' #}}",
      "selected guidelines:{{% for tool in toolsSelectedGuidelines %}} {{# tool[0] #}}={{# tool[1] | join: ' / ' #}}|{{% endfor %}}end",
      "prompt guidelines: {{# promptGuidelines | join: ' / ' #}}",
      "snippets: {{# toolSnippets.read #}} / {{# toolSnippets.edit #}}",
      "selected snippets:{{% for tool in toolSelectedSnippets %}} {{# tool[0] #}}={{# tool[1] #}}|{{% endfor %}}end",
    ].join("\n");

    const output = await render(config, template, {
      selectedModel: model("openrouter", "anthropic/claude-sonnet"),
      selectedTools: ["read", "bash"],
      allTools: [tool("read", ["Original tool guideline"])],
      systemPromptOptions: {
        toolSnippets: {
          read: "Pi-provided read snippet",
          edit: "Pi-provided edit snippet",
        },
        toolGuidelines: {
          read: ["Use read instead of cat", "Read complete files"],
          bash: ["Use bash carefully"],
          edit: ["Use edit for targeted changes"],
        },
        promptGuidelines: ["Keep replies concise", "Show file paths"],
      },
    });

    expect(output).toContain("model: openrouter/anthropic/claude-sonnet");
    expect(output).toContain("tools: read, bash");
    expect(output).toContain(
      "read: Use read instead of cat / Read complete files\nbash: Use bash carefully",
    );
    expect(output).toContain(
      "read guidelines: Use read instead of cat / Read complete files",
    );
    expect(output).toContain(
      "prompt guidelines: Keep replies concise / Show file paths",
    );
    expect(output).toContain(
      "snippets: Pi-provided read snippet / Pi-provided edit snippet",
    );
    expect(output).toContain("edit: Use edit for targeted changes");
    expect(output).toContain(
      "selected guidelines: read=Use read instead of cat / Read complete files| bash=Use bash carefully|end",
    );
    expect(output).toContain(
      "selected snippets: read=Pi-provided read snippet|end",
    );
    expect(output).not.toContain("Original tool guideline");

    await expect(
      render(
        config,
        [
          "{{# toolGuidelines.size #}}",
          "{{# toolsSelectedGuidelines.size #}}",
          "{{# toolSnippets.size #}}",
          "{{# toolSelectedSnippets.size #}}",
          "{{# promptGuidelines.size #}}",
        ].join(" / "),
        {selectedTools: ["read"]},
      ),
    ).resolves.toBe("0 / 0 / 0 / 0 / 0");
  });
});

async function tempConfig(
  options: {agents?: readonly Agent[]} = {},
): Promise<AgencyConfig> {
  const root = await mkdtemp(path.join(tmpdir(), "agency-prompt-"));
  tempDirs.push(root);

  return {
    settings: {},
    agents: [...(options.agents ?? [])],
    disabledAgents: [],
    invalidAgents: [],
    agentOverrides: [],
    dirs: {
      global: configDir("global", path.join(root, "global")),
      project: configDir("project", path.join(root, "project")),
    },
  };
}

function configDir(scope: AgencyConfigScope, base: string): AgencyConfigDir {
  return {
    scope,
    path: base,
    agentsPath: path.join(base, "agents"),
    templatesPath: path.join(base, "templates"),
  };
}

/** Renders a template against the variables Pi builds for it. */
async function render(
  config: AgencyConfig,
  promptTemplate: string,
  options: {
    selectedModel?: Model<Api>;
    parentSessionId?: string | null;
    selectedTools?: readonly string[];
    selectedSkills?: readonly Skill[];
    allTools?: readonly ToolInfo[];
    systemPromptOptions?: Partial<BuildSystemPromptOptions>;
  } = {},
): Promise<string> {
  const renderPrompt = await createPromptRenderer([
    config.dirs.global.templatesPath,
    config.dirs.project.templatesPath,
  ]);

  const output = await renderPrompt({
    agent: {id: "tester", path: "/tmp/tester.md", promptTemplate},
    vars: buildTemplateVars({
      subagents: config.agents,
      systemPromptOptions: {cwd: "/proj/app", ...options.systemPromptOptions},
      selectedModel: options.selectedModel ?? model("provider-1", "model-1"),
      parentSessionId: options.parentSessionId ?? null,
      selectedTools: options.selectedTools ?? [],
      selectedSkills: options.selectedSkills ?? [],
      allTools: options.allTools ?? [],
    }),
  });
  return output.preamble;
}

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

function agent(
  id: string,
  options: {
    name?: string;
    description?: string;
    mode: "primary" | "subagent" | "all";
    scope?: AgencyConfigScope;
    variants?: Agent["settings"]["variants"];
  },
): Agent {
  return {
    id,
    path: `/agents/${id}.md`,
    scope: options.scope ?? "project",
    settings: {
      name: options.name,
      description: options.description,
      mode: options.mode,
      metadata: {},
      ...PiAgentSettingsSchema.parse({
        models: [{model: "default", thinking: "default"}],
        variants: options.variants,
      }),
    },
    promptTemplate: `You are ${id}`,
  };
}

function tool(name: string, promptGuidelines: string[] = []): ToolInfo {
  return {
    name,
    exposure: "direct",
    description: `${name} tool`,
    parameters: {type: "object", properties: {}},
    promptGuidelines,
    sourceInfo: {
      path: `/tools/${name}.ts`,
      source: "test",
      scope: "project",
      origin: "top-level",
    },
  };
}

function skill(params: {
  name: string;
  description: string;
  filePath: string;
  disableModelInvocation?: boolean;
}): Skill {
  return {
    name: params.name,
    description: params.description,
    filePath: params.filePath,
    baseDir: path.dirname(params.filePath),
    disableModelInvocation: params.disableModelInvocation ?? false,
    sourceInfo: {
      path: params.filePath,
      source: "test",
      scope: "project",
      origin: "top-level",
    },
  };
}
