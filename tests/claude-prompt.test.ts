import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test, vi} from "vitest";
import {AGENCY_DIR_ENV} from "@reemus/harness-agency-core";
import {renderClaudePrompt} from "../harness/claude/src/prompt.js";

/** The sections Claude Code composes for a current model, cut to four. */
const GIVEN = [
  {id: "lean_body", scope: "shared"},
  {id: "pronouns", scope: "session"},
  {id: "memory", scope: "session"},
  {id: "env_info_simple", scope: "session"},
] as const;

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("the arrangement of Claude Code's sections", () => {
  test("an agent file without tags follows Claude Code's sections, each on its side", async () => {
    const sections = await arrange(
      'Agent text\n{{% section "notes" %}}Notes{{% endsection %}}',
    );

    expect(sections).toEqual([
      {id: "lean_body", scope: "shared"},
      {id: "pronouns", scope: "session"},
      {id: "memory", scope: "session"},
      {id: "env_info_simple", scope: "session"},
      {id: "agency:text:1", scope: "session", text: "Agent text"},
      {id: "agency:notes", scope: "session", text: "Notes"},
    ]);
  });

  test("the cache boundary tag decides every section's side", async () => {
    const sections = await arrange(
      [
        "Shared text",
        '{{% claude_section "memory" %}}',
        "{{% claude_cache_boundary %}}",
        "Session text",
      ].join("\n"),
    );

    expect(sections).toEqual([
      {id: "lean_body", scope: "shared"},
      {id: "agency:text:1", scope: "shared", text: "Shared text"},
      {id: "memory", scope: "shared"},
      {id: "pronouns", scope: "session"},
      {id: "env_info_simple", scope: "session"},
      {id: "agency:text:2", scope: "session", text: "Session text"},
    ]);
  });

  test("a shared section the file places first keeps the shared side", async () => {
    const sections = await arrange(
      '{{% claude_section "lean_body" %}}\nAgent text',
    );

    expect(sections).toEqual([
      {id: "lean_body", scope: "shared"},
      {id: "pronouns", scope: "session"},
      {id: "memory", scope: "session"},
      {id: "env_info_simple", scope: "session"},
      {id: "agency:text:1", scope: "session", text: "Agent text"},
    ]);
  });

  test("the remaining tag puts every section that is not placed or excluded", async () => {
    const sections = await arrange(
      [
        "Opening",
        '{{% claude_section "memory" %}}',
        "{{% claude_sections_remaining %}}",
        "Closing",
      ].join("\n"),
      {exclude: ["pronouns"]},
    );

    // Agent text opens the prompt, so no section is left on the shared side.
    expect(sections).toEqual([
      {id: "agency:text:1", scope: "session", text: "Opening"},
      {id: "memory", scope: "session"},
      {id: "lean_body", scope: "session"},
      {id: "env_info_simple", scope: "session"},
      {id: "agency:text:2", scope: "session", text: "Closing"},
    ]);
  });

  test("a tag places an excluded section, and * excludes every other", async () => {
    const response = await render(
      'Agent text\n{{% claude_section "memory" %}}\n{{% claude_section "absent" %}}',
      {exclude: ["*", "typo"]},
    );

    expect(response).toMatchObject({
      sections: [
        {id: "agency:text:1", scope: "session", text: "Agent text"},
        {id: "memory", scope: "session"},
      ],
      placed: ["memory"],
      unmatched: {tags: ["absent"], excludes: ["typo"]},
    });
  });

  test.for([
    {
      name: "a section placed twice",
      reason: /appears twice/u,
      file: '{{% claude_section "memory" %}}{{% claude_section "memory" %}}',
    },
    {
      name: "two cache boundaries",
      reason: /appears twice/u,
      file: "{{% claude_cache_boundary %}}{{% claude_cache_boundary %}}",
    },
    {
      name: "two remaining tags",
      reason: /appears twice/u,
      file: "{{% claude_sections_remaining %}}{{% claude_sections_remaining %}}",
    },
    {
      name: "a placement tag inside a section block",
      reason: /no position in the prompt/u,
      file: '{{% section "notes" %}}{{% claude_section "memory" %}}{{% endsection %}}',
    },
    {
      name: "a placement tag inside a capture",
      reason: /no position in the prompt/u,
      file: "{{% capture held %}}{{% claude_cache_boundary %}}{{% endcapture %}}Text",
    },
  ])("rejects $name", async ({file, reason}) => {
    await expect(render(file)).rejects.toThrow(reason);
  });

  // Claude Code sends its own prompt when a shared section follows a session
  // one, and says so in its debug log alone.
  test.for([
    "Agent text",
    '{{% claude_section "memory" %}}\nText\n{{% claude_section "lean_body" %}}',
    "Text\n{{% claude_cache_boundary %}}\n{{% claude_sections_remaining %}}",
    '{{% claude_sections_remaining %}}\n{{% claude_cache_boundary %}}\n{{% section "notes" %}}Notes{{% endsection %}}',
  ])("no shared section follows a session one: %s", async (file) => {
    const scopes = (await arrange(file)).map(({scope}) => scope);

    expect(scopes.join(" ")).not.toContain("session shared");
  });
});

describe("the default agent", () => {
  test("with none, Agency leaves the prompt to Claude Code", async () => {
    const response = await render("Agent text", {
      settings: "claude.defaultAgent: null\ndefaultAgent: main\n",
    });

    expect(response).toEqual({agent: null});
  });

  test.for([
    {
      name: "one that is missing",
      settings: "defaultAgent: absent\n",
      reason: /not available/u,
    },
    {
      name: "one that is invalid",
      reason: /Invalid agent settings/u,
      settings: "defaultAgent: main\nagents:\n  main: {}\n",
    },
    {
      name: "one that is a subagent only",
      reason: /subagent only/u,
      settings: "defaultAgent: main\nagents:\n  main: {mode: subagent}\n",
    },
  ])("rejects $name", async ({settings, reason}) => {
    await expect(render("Agent text", {settings})).rejects.toThrow(reason);
  });
});

type RenderOptions = {
  /** `claude.excludeSections` of the agent. */
  exclude?: readonly string[];
  /** The whole `settings.yaml`, in place of one that makes `main` the agent. */
  settings?: string;
};

/** Renders an agent file as the default agent `main` of a scratch folder. */
async function render(agentFile: string, options: RenderOptions = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "agency-claude-"));
  tempDirs.push(root);

  const globalDir = path.join(root, "agency");
  await mkdir(path.join(globalDir, "agents"), {recursive: true});
  await writeFile(path.join(globalDir, "agents", "main.md"), agentFile);
  await writeFile(
    path.join(globalDir, "settings.yaml"),
    options.settings ??
      [
        "defaultAgent: main",
        "agents:",
        "  main:",
        "    mode: primary",
        `    claude.excludeSections: ${JSON.stringify(options.exclude ?? [])}`,
        "",
      ].join("\n"),
  );
  vi.stubEnv(AGENCY_DIR_ENV, globalDir);

  return renderClaudePrompt({
    cwd: path.join(root, "project"),
    model: "test-model",
    sections: [...GIVEN],
  });
}

async function arrange(agentFile: string, options?: RenderOptions) {
  const response = await render(agentFile, options);
  if (response.agent === null) throw new Error("No agent rendered");

  return response.sections;
}
