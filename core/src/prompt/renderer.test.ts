import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import {
  type AgentPromptOutput,
  type AgentPromptSources,
  createPromptLayoutRenderer,
  createPromptRenderer,
  type PromptRenderer,
} from "./renderer.js";

/** Two template folders, the project one replacing the global one. */
type TemplateDirs = {global: string; project: string};

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("agent prompt rendering", () => {
  test("interpolates template variables with custom delimiters", async () => {
    const dirs = await tempTemplateDirs();

    await expect(render(dirs, "dir: {{# cwd #}}")).resolves.toBe(
      "dir: /proj/app",
    );
  });

  test("leaves literal {{ }} braces untouched", async () => {
    const dirs = await tempTemplateDirs();
    const template = "Treat {{ value }} and {{value}} as placeholders.";

    await expect(render(dirs, template)).resolves.toBe(template);
  });

  test("raw blocks emit template syntax literally", async () => {
    const dirs = await tempTemplateDirs();

    await expect(
      render(dirs, "{{% raw %}}{{# cwd #}}{{% endraw %}}"),
    ).resolves.toBe("{{# cwd #}}");
  });

  test("unknown variables fail the render and name the agent", async () => {
    const dirs = await tempTemplateDirs();

    await expect(render(dirs, "{{# sklilsXml #}}")).rejects.toThrow(
      /agent "tester"/u,
    );
  });

  test("unknown filters fail the render", async () => {
    const dirs = await tempTemplateDirs();

    await expect(render(dirs, "{{# cwd | frobnicate #}}")).rejects.toThrow(
      /agent "tester"/u,
    );
  });
});

describe("template partials", () => {
  test("renders a partial by extensionless name", async () => {
    const dirs = await tempTemplateDirs({
      global: {"shared-style.md": "Be terse."},
    });

    await expect(render(dirs, '{{% render "shared-style" %}}')).resolves.toBe(
      "Be terse.",
    );
  });

  test("partials see template variables without explicit arguments", async () => {
    const dirs = await tempTemplateDirs({
      global: {
        "context.md":
          "{{% for file in contextFiles %}}{{# file.path #}}{{% endfor %}} in {{# cwd #}} from {{# parentSessionId #}}",
      },
    });

    const output = render(dirs, '{{% render "context" %}}', {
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
    const dirs = await tempTemplateDirs({
      global: {
        "context.md":
          "{{% for file in files %}}{{# file.path #}}{{% endfor %}}",
      },
    });

    const output = render(
      dirs,
      '{{% render "context", files: contextFiles %}}',
      {vars: {contextFiles: [{path: "AGENTS.md", content: "x"}]}},
    );

    await expect(output).resolves.toBe("AGENTS.md");
  });

  test("project partials override global partials with the same name", async () => {
    const dirs = await tempTemplateDirs({
      global: {"style.md": "global style"},
      project: {"style.md": "project style"},
    });

    await expect(render(dirs, '{{% render "style" %}}')).resolves.toBe(
      "project style",
    );
  });

  test("empty partial files are skipped in favor of other scopes", async () => {
    const dirs = await tempTemplateDirs({
      global: {"style.md": "global style"},
      project: {"style.md": "   "},
    });

    await expect(render(dirs, '{{% render "style" %}}')).resolves.toBe(
      "global style",
    );
  });
});

describe("prompt sections", () => {
  test("strips tool directives before rendering agents and partials", async () => {
    const dirs = await tempTemplateDirs({
      global: {
        "policy.md":
          "<!-- oxfmt-ignore-start -->\nPolicy\n<!-- oxfmt-ignore-end -->",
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
    const result = await renderOutput(dirs, template, {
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
      path.join(dirs.project, "catalog.md"),
    );
  });

  test("strips directives in quotes, list items, and after text, and keeps what authors wrote", async () => {
    const dirs = await tempTemplateDirs({});
    const template = [
      "<!-- @format -->",
      "<!-- markdownlint-disable MD013 -->",
      "> <!-- vale",
      "> off -->",
      "> Quote",
      "",
      "- <!--",
      "  prettier-ignore",
      "  -->",
      "  Item",
      "- <!-- prettier-ignore -->",
      "      indented code",
      "      keeps its indentation",
      "- <!-- prettier-ignore -->",
      "  - <!-- vale on -->",
      "  - Nested item",
      "- <!-- vale on -->",
      "- Next item",
      "",
      "A long line <!-- markdownlint-disable-line MD013 -->",
      "` <!-- markdownlint-disable-line --> `<!-- markdownlint-disable-line -->",
      "<!-- @format the answer as a table -->",
      "<!-- do-not-ignore: failing tests -->",
    ].join("\n");

    await expect(render(dirs, template)).resolves.toBe(
      [
        "> Quote",
        "",
        "- Item",
        "-     indented code",
        "      keeps its indentation",
        "- - Nested item",
        "- Next item",
        "",
        "A long line",
        "` <!-- markdownlint-disable-line --> `",
        "<!-- @format the answer as a table -->",
        "<!-- do-not-ignore: failing tests -->",
      ].join("\n"),
    );
  });

  test("keeps directives in fenced code", async () => {
    const dirs = await tempTemplateDirs({});
    const template = [
      "````md",
      "```",
      "> ````",
      "- ````",
      "<!-- prettier-ignore -->",
      "````",
      "",
      "- ~~~",
      "  <!-- oxfmt-ignore -->",
      "  ~~~",
    ].join("\n");

    await expect(
      render(dirs, `${template}\n<!-- oxfmt-ignore -->\nAfter`),
    ).resolves.toBe(`${template}\nAfter`);
  });

  test("unwraps prose in agent files and partials only for an agent that asks", async () => {
    const dirs = await tempTemplateDirs({
      global: {"style.md": "Partial that\nwraps."},
    });
    // One renderer serves every agent, so the first render must not decide
    // how a later agent sees a partial.
    const renderer = await createPromptRenderer([dirs.global, dirs.project]);
    const template = 'Agent text that\nwraps.\n\n{{% render "style" %}}';

    await expect(
      render(dirs, template, {renderer, unwrapProse: true}),
    ).resolves.toBe("Agent text that wraps.\n\nPartial that wraps.");
    await expect(render(dirs, template, {renderer})).resolves.toBe(
      "Agent text that\nwraps.\n\nPartial that\nwraps.",
    );
  });

  test("trims only outer blank lines and clips nested source spans to retained text", async () => {
    const dirs = await tempTemplateDirs({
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
    const result = await renderOutput(dirs, template, {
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
          label: path.join(dirs.global, "catalog.md"),
          text,
          children: [
            {
              label: path.join(dirs.global, "body.md"),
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
    await expect(renderOutput(dirs, template)).resolves.toEqual(result);
  });

  test("captures partials separately and attributes each output to its sources", async () => {
    const dirs = await tempTemplateDirs({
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
      dirs,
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
        label: path.join(dirs.global, "policy.md"),
        text: "Stay precise.",
        children: [],
      },
    ]);
    expect(sources?.sections.catalog).toEqual({
      label: path.join(dirs.global, "sections.md"),
      text: result.sections.catalog,
      children: [
        {
          label: path.join(dirs.global, "catalog.md"),
          text: "Tools: /proj/app",
          children: [
            {
              label: path.join(dirs.global, "entry.md"),
              text: "/proj/app",
              children: [],
            },
          ],
        },
      ],
    });
  });

  test("isolates concurrent renders and does not retain skipped sections", async () => {
    const dirs = await tempTemplateDirs({
      global: {"entry.md": "{{# parentSessionId #}}"},
    });
    const renderer = await createPromptRenderer([dirs.global, dirs.project]);
    const template =
      'Base{{% if parentSessionId %}}{{% section "catalog" %}}{{% render "entry" %}}{{% endsection %}}{{% endif %}}';
    const output = await Promise.all(
      ["first", "second"].map((parentSessionId) =>
        renderOutput(dirs, template, {renderer, vars: {parentSessionId}}),
      ),
    );
    expect(output.map((value) => value.sections)).toEqual([
      {catalog: "first"},
      {catalog: "second"},
    ]);
    await expect(renderOutput(dirs, template, {renderer})).resolves.toEqual({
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
    await expect(
      renderOutput(await tempTemplateDirs(), template),
    ).rejects.toThrow(error);
  });

  test("rejects nesting through a partial and recovers on the next render", async () => {
    const dirs = await tempTemplateDirs({
      global: {
        "nested.md": '{{% section "inner" %}}Inner{{% endsection %}}',
      },
    });
    const renderer = await createPromptRenderer([dirs.global, dirs.project]);
    await expect(
      renderOutput(
        dirs,
        'Base{{% section "outer" %}}{{% render "nested" %}}{{% endsection %}}',
        {renderer},
      ),
    ).rejects.toThrow(/cannot be nested/u);
    await expect(
      renderOutput(dirs, 'Base{{% section "outer" %}}Fine{{% endsection %}}', {
        renderer,
      }),
    ).resolves.toEqual({preamble: "Base", sections: {outer: "Fine"}});
  });
});

describe("the Claude Code layout tags", () => {
  // One agent file serves every harness, so the tags that arrange Claude
  // Code's sections must leave a render that asks for no layout as it was.
  test("mark places in a layout, and render nothing without one", async () => {
    const dirs = await tempTemplateDirs({
      global: {"placed.md": 'Partial\n{{% claude_section "memory" %}}'},
    });
    const promptTemplate = [
      "Opening",
      '{{% render "placed" %}}',
      "{{% if isClaude %}}{{% claude_cache_boundary %}}{{% endif %}}",
      "Middle",
      "{{% claude_sections_remaining %}}",
      '{{% section "notes" %}}Notes{{% endsection %}}',
    ].join("\n");

    const renderLayout = await createPromptLayoutRenderer([
      dirs.global,
      dirs.project,
    ]);
    const vars = {isClaude: true};
    const parts = await renderLayout({
      agent: {
        id: "tester",
        path: "/tmp/tester.md",
        promptTemplate,
        settings: {},
      },
      vars,
    });
    const plain = await renderOutput(dirs, promptTemplate, {vars});

    expect(parts).toEqual([
      {kind: "text", text: "Opening\nPartial"},
      {kind: "claude_section", id: "memory"},
      {kind: "claude_cache_boundary"},
      {kind: "text", text: "Middle"},
      {kind: "claude_sections_remaining"},
      {kind: "section", name: "notes", text: "Notes"},
    ]);
    expect(plain.preamble.trim().split(/\n+/u)).toEqual([
      "Opening",
      "Partial",
      "Middle",
    ]);
    expect(plain.sections).toEqual({notes: "Notes"});
  });
});

async function tempTemplateDirs(
  options: {
    global?: Record<string, string>;
    project?: Record<string, string>;
  } = {},
): Promise<TemplateDirs> {
  const root = await mkdtemp(path.join(tmpdir(), "agency-prompt-"));
  tempDirs.push(root);

  const dirs: TemplateDirs = {
    global: path.join(root, "global"),
    project: path.join(root, "project"),
  };

  for (const scope of ["global", "project"] as const) {
    const files = options[scope];
    if (!files) continue;
    await mkdir(dirs[scope], {recursive: true});
    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(dirs[scope], name), content);
    }
  }

  return dirs;
}

async function render(
  dirs: TemplateDirs,
  promptTemplate: string,
  options: Parameters<typeof renderOutput>[2] = {},
): Promise<string> {
  return (await renderOutput(dirs, promptTemplate, options)).preamble;
}

async function renderOutput(
  dirs: TemplateDirs,
  promptTemplate: string,
  options: {
    renderer?: PromptRenderer;
    onRendered?: (sources: AgentPromptSources) => void;
    vars?: Readonly<Record<string, unknown>>;
    unwrapProse?: boolean;
  } = {},
): Promise<AgentPromptOutput> {
  const renderPrompt =
    options.renderer ??
    (await createPromptRenderer([dirs.global, dirs.project]));

  return renderPrompt({
    agent: {
      id: "tester",
      path: "/tmp/tester.md",
      promptTemplate,
      settings: {unwrapProse: options.unwrapProse},
    },
    vars: {cwd: "/proj/app", ...options.vars},
    onRendered: options.onRendered,
  });
}
