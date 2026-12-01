import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import type {Api, Model} from "@earendil-works/pi-ai";
import type {
  BuildSystemPromptOptions,
  ExtensionContext,
  Skill,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";
import {
  type AgentPromptOutput,
  type AgentPromptRenderer,
  type AgentPromptSources,
  createAgentPromptRenderer,
} from "./prompt.js";
import {
  type AgencyConfig,
  type AgencyConfigDir,
  type AgencyConfigScope,
  type Agent,
  AgentSettingsSchema,
  type PiContextFile,
} from "./types.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("agent prompt rendering", () => {
  test("interpolates template variables with custom delimiters", async () => {
    const config = await tempConfig();

    await expect(render(config, "dir: {{# cwd #}}")).resolves.toBe(
      "dir: /proj/app",
    );
  });

  test("leaves literal {{ }} braces untouched", async () => {
    const config = await tempConfig();
    const template = "Treat {{ value }} and {{value}} as placeholders.";

    await expect(render(config, template)).resolves.toBe(template);
  });

  test("raw blocks emit template syntax literally", async () => {
    const config = await tempConfig();

    await expect(
      render(config, "{{% raw %}}{{# cwd #}}{{% endraw %}}"),
    ).resolves.toBe("{{# cwd #}}");
  });

  test("unknown variables fail the render and name the agent", async () => {
    const config = await tempConfig();

    await expect(render(config, "{{# sklilsXml #}}")).rejects.toThrow(
      /agent "tester"/u,
    );
  });

  test("unknown filters fail the render", async () => {
    const config = await tempConfig();

    await expect(render(config, "{{# cwd | frobnicate #}}")).rejects.toThrow(
      /agent "tester"/u,
    );
  });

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

describe("template partials", () => {
  test("renders a partial by extensionless name", async () => {
    const config = await tempConfig({
      global: {"shared-style.md": "Be terse."},
    });

    await expect(render(config, '{{% render "shared-style" %}}')).resolves.toBe(
      "Be terse.",
    );
  });

  test("partials see template variables without explicit arguments", async () => {
    const config = await tempConfig({
      global: {
        "context.md":
          "{{% for file in contextFiles %}}{{# file.path #}}{{% endfor %}} in {{# cwd #}} from {{# parentSessionId #}}",
      },
    });

    const output = render(config, '{{% render "context" %}}', {
      contextFiles: [{path: "AGENTS.md", content: "x"}] as PiContextFile[],
      parentSessionId: "parent-session",
    });

    await expect(output).resolves.toBe(
      "AGENTS.md in /proj/app from parent-session",
    );
  });

  test("render arguments overlay the template variables", async () => {
    const config = await tempConfig({
      global: {
        "context.md":
          "{{% for file in files %}}{{# file.path #}}{{% endfor %}}",
      },
    });

    const output = render(
      config,
      '{{% render "context", files: contextFiles %}}',
      {
        contextFiles: [{path: "AGENTS.md", content: "x"}] as PiContextFile[],
      },
    );

    await expect(output).resolves.toBe("AGENTS.md");
  });

  test("project partials override global partials with the same name", async () => {
    const config = await tempConfig({
      global: {"style.md": "global style"},
      project: {"style.md": "project style"},
    });

    await expect(render(config, '{{% render "style" %}}')).resolves.toBe(
      "project style",
    );
  });

  test("empty partial files are skipped in favor of other scopes", async () => {
    const config = await tempConfig({
      global: {"style.md": "global style"},
      project: {"style.md": "   "},
    });

    await expect(render(config, '{{% render "style" %}}')).resolves.toBe(
      "global style",
    );
  });
});

describe("prompt sections", () => {
  test("strips standalone Prettier directives before rendering agents and partials", async () => {
    const config = await tempConfig({
      global: {
        "policy.md":
          "<!-- prettier-ignore-start -->\nPolicy\n<!-- prettier-ignore-end -->",
        "catalog.md": "<!-- prettier-ignore -->\nGlobal catalog",
      },
      project: {
        "catalog.md":
          "<!-- prettier-ignore -->\r\nCatalog\r\n<!-- keep this comment -->",
      },
    });
    const template = [
      "<!-- prettier-ignore -->",
      '{{% render "policy" %}}',
      "<!-- prettier-ignore-start -->",
      '{{% section "catalog" %}}',
      '{{% render "catalog" %}}',
      "{{% endsection %}}",
      "<!-- prettier-ignore-end -->",
      "Inline <!-- prettier-ignore --> stays.",
    ].join("\n");
    let sources: AgentPromptSources | undefined;
    const result = await renderOutput(config, template, {
      onRendered: (value) => {
        sources = value;
      },
    });

    expect(result).toEqual({
      customPrompt: "Policy\n\nInline <!-- prettier-ignore --> stays.",
      sections: {catalog: "Catalog\r\n<!-- keep this comment -->"},
    });
    expect(sources?.preamble.text).toBe(result.customPrompt);
    expect(sources?.preamble.children[0]?.text).toBe("Policy");
    expect(sources?.sections.catalog?.text).toBe(result.sections.catalog);
    expect(sources?.sections.catalog?.children[0]?.text).toBe(
      result.sections.catalog,
    );
    expect(sources?.sections.catalog?.children[0]?.label).toBe(
      path.join(config.dirs.project.templatesPath, "catalog.md"),
    );
  });

  test("trims only outer blank lines and clips nested source spans to retained text", async () => {
    const config = await tempConfig({
      global: {
        "body.md":
          "{{% if true %}}\r\n\r\n    first  \r\n\r\n    second\r\n\r\n{{% endif %}}",
        "catalog.md": '{{% render "body" %}}',
        "blank.md": "{{% if true %}}\n \n{{% endif %}}",
      },
    });
    const template = [
      "Base",
      '{{% section "catalog" %}}',
      '{{% render "blank" %}}{{% render "catalog" %}}{{% render "blank" %}}',
      "{{% endsection %}}",
      '{{% section "empty" %}}{{% render "blank" %}}{{% endsection %}}',
    ].join("\n");
    let sources: AgentPromptSources | undefined;
    const result = await renderOutput(config, template, {
      onRendered: (value) => {
        sources = value;
      },
    });
    const text = "    first  \r\n\r\n    second";
    expect(result.sections).toEqual({catalog: text, empty: ""});
    expect(sources?.sections.catalog).toEqual({
      label: "/tmp/tester.md",
      text,
      children: [
        {
          label: path.join(config.dirs.global.templatesPath, "catalog.md"),
          text,
          children: [
            {
              label: path.join(config.dirs.global.templatesPath, "body.md"),
              text,
              children: [],
            },
          ],
        },
      ],
    });
    expect(sources?.sections.empty).toEqual({
      label: "/tmp/tester.md",
      text: "",
      children: [],
    });
    await expect(renderOutput(config, template)).resolves.toEqual(result);
  });

  test("captures partials separately and attributes each output to its sources", async () => {
    const config = await tempConfig({
      global: {
        "policy.md": "Stay precise.",
        "catalog.md": 'Tools: {{% render "entry", name: cwd %}}',
        "entry.md": "{{# name #}}",
        "sections.md":
          '{{% section "catalog" %}}{{% render "catalog" %}}{{% endsection %}}',
      },
    });
    let sources: AgentPromptSources | undefined;
    const result = await renderOutput(
      config,
      [
        '{{% render "policy" %}}',
        '{{% render "sections" %}}',
        '{{% section "skills" %}}{{# skillsXml #}}{{% endsection %}}',
        "Continue.",
      ].join("\n"),
      {
        onRendered: (value) => {
          sources = value;
        },
      },
    );

    expect(result).toEqual({
      customPrompt: "Stay precise.\n\n\nContinue.",
      sections: {catalog: "Tools: /proj/app", skills: ""},
    });
    expect(sources?.preamble.text).toBe(result.customPrompt);
    expect(sources?.preamble.children).toEqual([
      {
        label: path.join(config.dirs.global.templatesPath, "policy.md"),
        text: "Stay precise.",
        children: [],
      },
    ]);
    expect(sources?.sections.catalog).toEqual({
      label: path.join(config.dirs.global.templatesPath, "sections.md"),
      text: result.sections.catalog,
      children: [
        {
          label: path.join(config.dirs.global.templatesPath, "catalog.md"),
          text: "Tools: /proj/app",
          children: [
            {
              label: path.join(config.dirs.global.templatesPath, "entry.md"),
              text: "/proj/app",
              children: [],
            },
          ],
        },
      ],
    });
  });

  test("isolates concurrent renders and does not retain skipped sections", async () => {
    const config = await tempConfig({
      global: {"entry.md": "{{# parentSessionId #}}"},
    });
    const renderer = await createAgentPromptRenderer(config);
    const template =
      'Base{{% if parentSessionId %}}{{% section "catalog" %}}{{% render "entry" %}}{{% endsection %}}{{% endif %}}';
    const output = await Promise.all(
      ["first", "second"].map((parentSessionId) =>
        renderOutput(config, template, {renderer, parentSessionId}),
      ),
    );
    expect(output.map((value) => value.sections)).toEqual([
      {catalog: "first"},
      {catalog: "second"},
    ]);
    await expect(renderOutput(config, template, {renderer})).resolves.toEqual({
      customPrompt: "Base",
      sections: {},
    });
  });

  test.each([
    ["Base{{% section skills %}}x{{% endsection %}}", /quoted lowercase/u],
    ['Base{{% section "Skills" %}}x{{% endsection %}}', /quoted lowercase/u],
    ['Base{{% section "preamble" %}}x{{% endsection %}}', /preamble/u],
    ['Base{{% section "skills" %}}x', /Unclosed section/u],
    [
      'Base{{% section "skills" %}}x{{% section "nested" %}}y{{% endsection %}}{{% endsection %}}',
      /cannot be nested/u,
    ],
    [
      'Base{{% section "skills" %}}{{% endsection %}}{{% section "skills" %}}x{{% endsection %}}',
      /Duplicate section/u,
    ],
    [
      '{{% section "skills" %}}x{{% endsection %}}',
      /base instructions must not be empty/u,
    ],
    ["  ", /base instructions must not be empty/u],
  ])("rejects invalid declarations: %s", async (template, error) => {
    await expect(renderOutput(await tempConfig(), template)).rejects.toThrow(
      error,
    );
  });

  test("rejects nesting through a partial and recovers on the next render", async () => {
    const config = await tempConfig({
      global: {
        "nested.md": '{{% section "inner" %}}Inner{{% endsection %}}',
      },
    });
    const renderer = await createAgentPromptRenderer(config);
    await expect(
      renderOutput(
        config,
        'Base{{% section "outer" %}}{{% render "nested" %}}{{% endsection %}}',
        {renderer},
      ),
    ).rejects.toThrow(/cannot be nested/u);
    await expect(
      renderOutput(
        config,
        'Base{{% section "outer" %}}Fine{{% endsection %}}',
        {renderer},
      ),
    ).resolves.toEqual({customPrompt: "Base", sections: {outer: "Fine"}});
  });
});

async function tempConfig(
  options: {
    global?: Record<string, string>;
    project?: Record<string, string>;
    agents?: readonly Agent[];
  } = {},
): Promise<AgencyConfig> {
  const root = await mkdtemp(path.join(tmpdir(), "agency-prompt-"));
  tempDirs.push(root);

  const dirs = {
    global: configDir("global", path.join(root, "global")),
    project: configDir("project", path.join(root, "project")),
  };

  for (const scope of ["global", "project"] as const) {
    const files = options[scope];
    if (!files) continue;
    await mkdir(dirs[scope].templatesPath, {recursive: true});
    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(dirs[scope].templatesPath, name), content);
    }
  }

  return {
    settings: {},
    agents: [...(options.agents ?? [])],
    disabledAgents: [],
    invalidAgents: [],
    agentOverrides: [],
    dirs,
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

async function render(
  config: AgencyConfig,
  promptTemplate: string,
  options: Parameters<typeof renderOutput>[2] = {},
): Promise<string> {
  return (await renderOutput(config, promptTemplate, options)).customPrompt;
}

async function renderOutput(
  config: AgencyConfig,
  promptTemplate: string,
  options: {
    renderer?: AgentPromptRenderer;
    onRendered?: (sources: AgentPromptSources) => void;
    contextFiles?: readonly PiContextFile[];
    selectedModel?: Model<Api>;
    parentSessionId?: string | null;
    selectedTools?: readonly string[];
    selectedSkills?: readonly Skill[];
    allTools?: readonly ToolInfo[];
    systemPromptOptions?: Partial<BuildSystemPromptOptions>;
  } = {},
): Promise<AgentPromptOutput> {
  const renderAgentPrompt =
    options.renderer ?? (await createAgentPromptRenderer(config));
  const selectedModel = options.selectedModel ?? model("provider-1", "model-1");

  return renderAgentPrompt({
    agent: {
      id: "tester",
      path: "/tmp/tester.md",
      scope: "project",
      settings: AgentSettingsSchema.parse({
        mode: "all",
        models: [{model: "default", thinking: "default"}],
      }),
      promptTemplate,
    },
    subagents: config.agents,
    ctx: {
      model: selectedModel,
    } as unknown as ExtensionContext,
    systemPromptOptions: {
      cwd: "/proj/app",
      contextFiles: [...(options.contextFiles ?? [])],
      ...options.systemPromptOptions,
    },
    selectedModel,
    parentSessionId: options.parentSessionId ?? null,
    selectedTools: options.selectedTools ?? [],
    selectedSkills: options.selectedSkills ?? [],
    allTools: options.allTools ?? [],
    onRendered: options.onRendered,
  });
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
    mode?: "primary" | "subagent" | "all";
    scope?: AgencyConfigScope;
    variants?: Agent["settings"]["variants"];
  } = {},
): Agent {
  return {
    id,
    path: `/agents/${id}.md`,
    scope: options.scope ?? "project",
    settings: AgentSettingsSchema.parse({
      name: options.name,
      description: options.description,
      mode: options.mode,
      models: [{model: "default", thinking: "default"}],
      variants: options.variants,
    }),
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
