import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import type {
  AgencyConfig,
  AgencyConfigDir,
  AgencyConfigScope,
} from "../config/types.js";
import {
  type AgentPromptOutput,
  type AgentPromptSources,
  createPromptRenderer,
  type PromptRenderer,
} from "./renderer.js";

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
      vars: {
        contextFiles: [{path: "AGENTS.md", content: "x"}],
        parentSessionId: "parent-session",
      },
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
      {vars: {contextFiles: [{path: "AGENTS.md", content: "x"}]}},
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
      preamble: "Policy\n\nInline <!-- prettier-ignore --> stays.",
      sections: {catalog: "Catalog\r\n<!-- keep this comment -->"},
    });
    expect(sources?.preamble.text).toBe(result.preamble);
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
        vars: {skillsXml: null},
        onRendered: (value) => {
          sources = value;
        },
      },
    );

    expect(result).toEqual({
      preamble: "Stay precise.\n\n\nContinue.",
      sections: {catalog: "Tools: /proj/app", skills: ""},
    });
    expect(sources?.preamble.text).toBe(result.preamble);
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
    const renderer = await createPromptRenderer(config);
    const template =
      'Base{{% if parentSessionId %}}{{% section "catalog" %}}{{% render "entry" %}}{{% endsection %}}{{% endif %}}';
    const output = await Promise.all(
      ["first", "second"].map((parentSessionId) =>
        renderOutput(config, template, {renderer, vars: {parentSessionId}}),
      ),
    );
    expect(output.map((value) => value.sections)).toEqual([
      {catalog: "first"},
      {catalog: "second"},
    ]);
    await expect(renderOutput(config, template, {renderer})).resolves.toEqual({
      preamble: "Base",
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
    const renderer = await createPromptRenderer(config);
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
    ).resolves.toEqual({preamble: "Base", sections: {outer: "Fine"}});
  });
});

async function tempConfig(
  options: {
    global?: Record<string, string>;
    project?: Record<string, string>;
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
    agents: [],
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
  return (await renderOutput(config, promptTemplate, options)).preamble;
}

async function renderOutput(
  config: AgencyConfig,
  promptTemplate: string,
  options: {
    renderer?: PromptRenderer;
    onRendered?: (sources: AgentPromptSources) => void;
    vars?: Readonly<Record<string, unknown>>;
  } = {},
): Promise<AgentPromptOutput> {
  const renderPrompt = options.renderer ?? (await createPromptRenderer(config));

  return renderPrompt({
    agent: {id: "tester", path: "/tmp/tester.md", promptTemplate},
    vars: {cwd: "/proj/app", ...options.vars},
    onRendered: options.onRendered,
  });
}
