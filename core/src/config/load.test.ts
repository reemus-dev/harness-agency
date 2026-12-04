import {mkdir, mkdtemp, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import {z} from "zod";
import {loadAgencyConfig} from "./load.js";
import type {HarnessSchemas} from "./types.js";

// A harness with enough of its own keys to exercise the loader. Each harness
// package tests its real schema.
const TestAgentSchemas = {
  models: z.array(z.string()).nonempty(),
  flags: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  /** Its parsed value is not one it accepts. */
  level: z.string().transform(Number).optional(),
};

const harness: HarnessSchemas<typeof TestAgentSchemas> = {
  id: "pi",
  agent: TestAgentSchemas,
  rootDefaults: ["flags", "models", "level"],
};

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("agency config loading", () => {
  test("returns empty config when agency dirs do not exist", async () => {
    const {load} = await tempAgency();

    await expect(load()).resolves.toMatchObject({
      settings: {},
      agents: [],
      invalidAgents: [],
    });
  });

  test("recursively matches filename IDs to settings and uses the entire Markdown as the prompt", async () => {
    const {globalDir, load} = await tempAgency();
    const prompt =
      "---\nname: Prompt content, not config\n---\nScout deeply.\n";

    await writeAgent(globalDir, "research/scout.MD", prompt);
    await writeSettings(
      globalDir,
      agentSettingsYaml("scout", {
        name: "Scout",
        description: "Finds relevant code",
        mode: "all",
      }),
    );

    const config = await load();

    expect(config.agents).toMatchObject([
      {
        id: "scout",
        scope: "global",
        path: path.join(globalDir, "agents", "research", "scout.MD"),
        settings: {name: "Scout", description: "Finds relevant code"},
        promptTemplate: prompt,
      },
    ]);
  });

  test("later recursive prompts replace duplicate IDs with a diagnostic", async () => {
    const {globalDir, load} = await tempAgency();
    const firstPath = path.join(globalDir, "agents", "a", "scout.md");
    const lastPath = path.join(globalDir, "agents", "z", "scout.md");

    await writeAgent(globalDir, "z/scout.md", "last prompt");
    await writeAgent(globalDir, "a/scout.md", "first prompt");
    await writeSettings(globalDir, agentSettingsYaml("scout", {mode: "all"}));

    const config = await load();

    expect(config.agents).toMatchObject([
      {id: "scout", path: lastPath, promptTemplate: "last prompt"},
    ]);
    expect(config.agentOverrides).toEqual([
      {
        id: "scout",
        replacedPath: firstPath,
        replacementPath: lastPath,
      },
    ]);
  });

  test("does not traverse directory symlinks", async () => {
    const {root, globalDir, load} = await tempAgency();
    const externalAgentsPath = path.join(root, "external-agents");
    const agentsPath = path.join(globalDir, "agents");

    await mkdir(externalAgentsPath, {recursive: true});
    await writeFile(path.join(externalAgentsPath, "escaped.md"), "outside");
    await mkdir(agentsPath, {recursive: true});
    await symlink(
      externalAgentsPath,
      path.join(agentsPath, "linked-agents"),
      "dir",
    );

    const config = await load();

    expect(config.agents).toEqual([]);
  });

  test("holds harness keys without their prefix and applies defaults after the merge", async () => {
    const {globalDir, load} = await tempAgency();

    await writeAgent(globalDir, "plain.md", "Plain prompt");
    await writeAgent(globalDir, "worker.md", "Worker prompt");
    await writeSettings(
      globalDir,
      [
        "agents:",
        "  plain:",
        "    name: Plain",
        "    mode: primary",
        "    pi.models: [default]",
        "  worker:",
        "    description: Does delegated work",
        "    mode: subagent",
        "    pi.models: [provider/model]",
        "    pi.flags: ['--no-skills']",
        "    pi.env:",
        "      WORKER_DEPTH: '2'",
        "    metadata:",
        "      team: research",
        "",
      ].join("\n"),
    );

    const config = await load();

    expect(config.invalidAgents).toEqual([]);
    expect(config.agents.map((agent) => agent.settings)).toEqual([
      {
        name: "Plain",
        mode: "primary",
        models: ["default"],
        flags: [],
        env: {},
        metadata: {},
      },
      {
        description: "Does delegated work",
        mode: "subagent",
        models: ["provider/model"],
        flags: ["--no-skills"],
        env: {WORKER_DEPTH: "2"},
        metadata: {team: "research"},
      },
    ]);
  });

  test("shallow-merges agent properties while prompts override independently across scopes", async () => {
    const {globalDir, projectDir, load} = await tempAgency();

    await writeAgent(globalDir, "planner.md", "global prompt");
    await writeAgent(projectDir, "planner.md", "project prompt");
    await writeSettings(
      globalDir,
      [
        "agents:",
        "  planner:",
        "    name: Planner",
        "    mode: all",
        "    pi.models: [global/model]",
        "    pi.flags: [global]",
        "    pi.env:",
        "      GLOBAL: 'yes'",
        "      SHARED: global",
        "    metadata:",
        "      owner: global",
        "",
      ].join("\n"),
    );
    await writeSettings(
      projectDir,
      [
        "agents:",
        "  planner:",
        "    pi.models: [project/model]",
        "    pi.flags: []",
        "    pi.env:",
        "      PROJECT: 'yes'",
        "    metadata:",
        "      owner: project",
        "",
      ].join("\n"),
    );

    const config = await load();
    const [planner] = config.agents;

    expect(planner).toMatchObject({
      id: "planner",
      scope: "project",
      path: path.join(projectDir, "agents", "planner.md"),
      promptTemplate: "project prompt",
      settings: {
        name: "Planner",
        mode: "all",
        models: ["project/model"],
        flags: [],
        env: {PROJECT: "yes"},
        metadata: {owner: "project"},
      },
    });
    expect(planner?.settings.env).not.toHaveProperty("GLOBAL");
    expect(config.agentOverrides).toHaveLength(1);
  });

  test("reads nothing from an untrusted project, so an agent it overrides stays global", async () => {
    const {globalDir, projectDir, load} = await tempAgency();

    await writeAgent(globalDir, "planner.md", "global prompt");
    await writeSettings(
      globalDir,
      [
        "agents:",
        "  planner:",
        "    mode: all",
        "    pi.models: [global/model]",
        "",
      ].join("\n"),
    );
    await writeAgent(projectDir, "planner.md", "project prompt");
    await writeAgent(projectDir, "project-only.md", "project prompt");
    // Unreadable as settings, so reading it would fail the load.
    await writeSettings(projectDir, "agents: [");

    const config = await load(false);

    expect(config.agents).toEqual([
      expect.objectContaining({
        id: "planner",
        scope: "global",
        promptTemplate: "global prompt",
        settings: expect.objectContaining({models: ["global/model"]}),
      }),
    ]);
    expect(config.dirs.map(({scope}) => scope)).toEqual(["global"]);
    expect(config.untrustedProjectDir).toBe(projectDir);
  });

  test("excludes invalid and unmatched entries while valid siblings survive", async () => {
    const {globalDir, load} = await tempAgency();
    const settingsPath = path.join(globalDir, "settings.yaml");

    await Promise.all([
      writeAgent(globalDir, "valid.md", "valid prompt"),
      writeAgent(globalDir, "missing-config.md", "orphan prompt"),
      writeAgent(globalDir, "missing-mode.md", "bad prompt"),
      writeAgent(globalDir, "empty-models.md", "bad prompt"),
      writeAgent(globalDir, "bad-entry.md", "bad prompt"),
    ]);
    await writeSettings(
      globalDir,
      [
        "agents:",
        "  valid:",
        "    mode: all",
        "    pi.models: [default]",
        "  missing-prompt:",
        "    mode: primary",
        "    pi.models: [default]",
        "  missing-mode:",
        "    pi.models: [default]",
        "  empty-models:",
        "    mode: all",
        "    pi.models: []",
        "  bad-entry: nope",
        "",
      ].join("\n"),
    );

    const config = await load();

    expect(config.agents.map((agent) => agent.id)).toEqual(["valid"]);
    expect(config.invalidAgents.map((agent) => agent.id)).toEqual([
      "bad-entry",
      "empty-models",
      "missing-config",
      "missing-mode",
      "missing-prompt",
    ]);
    expect(
      config.invalidAgents.find((agent) => agent.id === "missing-config")?.path,
    ).toBe(path.join(globalDir, "agents", "missing-config.md"));
    expect(
      config.invalidAgents.find((agent) => agent.id === "missing-prompt")?.path,
    ).toBe(settingsPath);
    expect(
      config.invalidAgents.find((agent) => agent.id === "missing-prompt")
        ?.reason,
    ).toContain(settingsPath);
  });

  test("an invalid project settings entry owns the ID instead of falling back", async () => {
    const {globalDir, projectDir, load} = await tempAgency();
    const projectSettingsPath = path.join(projectDir, "settings.yaml");

    await writeAgent(globalDir, "planner.md", "global prompt");
    await writeSettings(globalDir, agentSettingsYaml("planner", {mode: "all"}));
    await writeSettings(
      projectDir,
      ["agents:", "  planner:", "    mode: child", ""].join("\n"),
    );

    const config = await load();

    expect(config.agents).toEqual([]);
    expect(config.invalidAgents).toMatchObject([
      {id: "planner", scope: "project", path: projectSettingsPath},
    ]);
    expect(config.invalidAgents[0]?.reason).toContain("Invalid agent settings");
  });

  test("merges top-level settings and applies replacement-style disabling", async () => {
    const {globalDir, projectDir, load} = await tempAgency();

    await writeAgent(globalDir, "planner.md", "plan");
    await writeAgent(globalDir, "reviewer.md", "review");
    await writeSettings(
      globalDir,
      [
        "defaultAgent: planner",
        "disableAgents: [planner]",
        "agents:",
        "  planner: {mode: all, pi.models: [default]}",
        "  reviewer: {mode: all, pi.models: [default]}",
        "",
      ].join("\n"),
    );
    await writeSettings(projectDir, "disableAgents: [reviewer]\n");

    const config = await load();

    expect(config.settings).toEqual({
      defaultAgent: "planner",
      disableAgents: ["reviewer"],
    });
    expect(config.agents.map((agent) => agent.id)).toEqual(["planner"]);
  });

  test("an agent for other harnesses is absent, with no diagnostic", async () => {
    const {globalDir, projectDir, load} = await tempAgency();

    await writeAgent(globalDir, "ours.md", "ours");
    await writeAgent(globalDir, "theirs.md", "theirs");
    await writeAgent(projectDir, "theirs.md", "theirs, replaced");
    await writeAgent(globalDir, "moved.md", "moved");
    await writeSettings(
      globalDir,
      [
        "agents:",
        "  ours: {mode: all, harnesses: [pi, claude], pi.models: [default]}",
        // Neither needs a key of this harness, and one has no prompt.
        "  theirs: {mode: all, harnesses: [claude]}",
        "  no-prompt: {mode: all, harnesses: [claude]}",
        "  moved: {mode: all, pi.models: [default]}",
        "",
      ].join("\n"),
    );
    await writeSettings(
      projectDir,
      ["agents:", "  moved: {harnesses: [claude]}", ""].join("\n"),
    );

    const config = await load();

    expect(config.agents.map((agent) => agent.id)).toEqual(["ours"]);
    expect(config.invalidAgents).toEqual([]);
    expect(config.agentOverrides).toEqual([]);
  });

  test("a root default reaches each agent that leaves the key out", async () => {
    const {globalDir, projectDir, load} = await tempAgency();

    await writeAgent(globalDir, "plain.md", "plain");
    await writeAgent(globalDir, "own.md", "own");
    await writeSettings(
      globalDir,
      [
        "pi.flags: [--from-root]",
        "pi.models: [root-model]",
        "pi.level: '3'",
        "unwrapProse: true",
        "agents:",
        "  plain: {mode: all}",
        "  own: {mode: all, pi.models: [own-model], pi.flags: [--own], unwrapProse: false}",
        "",
      ].join("\n"),
    );
    // A later file that leaves the key out keeps the earlier file's value.
    await writeSettings(projectDir, "disableAgents: []\n");

    const config = await load();

    expect(
      config.agents.map(({id, settings}) => [
        id,
        settings.flags,
        settings.models,
        settings.level,
        settings.unwrapProse,
      ]),
    ).toEqual([
      ["own", ["--own"], ["own-model"], 3, false],
      ["plain", ["--from-root"], ["root-model"], 3, true],
    ]);
  });

  test("skips another harness's keys without validating them", async () => {
    const {globalDir, load} = await tempAgency();

    await writeAgent(globalDir, "scout.md", "scout");
    await writeSettings(
      globalDir,
      [
        "claude.excludeSections: not a list",
        "agents:",
        "  scout:",
        "    mode: all",
        "    pi.models: [default]",
        "    claude.excludeSections: 5",
        "",
      ].join("\n"),
    );

    const config = await load();

    expect(config.invalidAgents).toEqual([]);
    expect(config.agents.map((agent) => agent.settings)).toEqual([
      {mode: "all", models: ["default"], flags: [], env: {}, metadata: {}},
    ]);
    expect(config.settings).toEqual({});
  });

  test("a harness key without its prefix is an unknown key", async () => {
    const {globalDir, load} = await tempAgency();

    await writeAgent(globalDir, "scout.md", "scout");
    await writeSettings(
      globalDir,
      [
        "agents:",
        "  scout: {mode: all, pi.models: [default], models: [default]}",
        "",
      ].join("\n"),
    );

    const config = await load();

    expect(config.agents).toEqual([]);
    expect(config.invalidAgents).toMatchObject([{id: "scout"}]);
    expect(config.invalidAgents[0]?.reason).toContain('"models"');

    const root = await tempAgency();
    await writeSettings(root.globalDir, "flags: []\n");

    await expect(root.load()).rejects.toThrow(/"flags"/u);
  });

  test.for([
    {name: "an agent", harnessDefault: "reviewer", expected: "reviewer"},
    {name: "none", harnessDefault: "null", expected: null},
  ])(
    "this harness's default agent replaces the shared one, with $name",
    async ({harnessDefault, expected}) => {
      const {globalDir, projectDir, load} = await tempAgency();

      await writeSettings(
        globalDir,
        [
          "defaultAgent: planner",
          `pi.defaultAgent: ${harnessDefault}`,
          "",
        ].join("\n"),
      );
      // Neither a later shared default nor another harness's takes its place.
      await writeSettings(
        projectDir,
        "defaultAgent: other\nclaude.defaultAgent: theirs\n",
      );

      const config = await load();

      expect(config.settings.defaultAgent).toBe(expected);
    },
  );

  test("throws for invalid YAML and invalid settings envelopes", async () => {
    const yaml = await tempAgency();
    await writeSettings(yaml.globalDir, "defaultAgent: [broken\n");

    await expect(yaml.load()).rejects.toThrow(/Invalid Agency settings YAML/u);

    const envelope = await tempAgency();
    await writeSettings(envelope.globalDir, "agents: []\n");

    await expect(envelope.load()).rejects.toThrow(
      /Invalid Agency settings in/u,
    );
  });
});

/** A scratch global folder and project, with neither folder created. */
async function tempAgency() {
  const root = await mkdtemp(path.join(tmpdir(), "agency-config-"));
  tempDirs.push(root);

  const globalDir = path.join(root, "global");
  const cwd = path.join(root, "project");
  return {
    root,
    globalDir,
    projectDir: path.join(cwd, ".agents", "agency"),
    load: (projectTrusted = true) =>
      loadAgencyConfig({cwd, globalDir, harness, projectTrusted}),
  };
}

function agentSettingsYaml(
  id: string,
  settings: {name?: string; description?: string; mode: string},
) {
  return [
    "agents:",
    `  ${id}:`,
    ...(settings.name ? [`    name: ${settings.name}`] : []),
    ...(settings.description
      ? [`    description: ${settings.description}`]
      : []),
    `    mode: ${settings.mode}`,
    "    pi.models: [default]",
    "",
  ].join("\n");
}

async function writeAgent(
  agencyDir: string,
  filename: string,
  content: string,
) {
  const agentPath = path.join(agencyDir, "agents", filename);
  await mkdir(path.dirname(agentPath), {recursive: true});
  await writeFile(agentPath, content);
}

async function writeSettings(agencyDir: string, content: string) {
  await mkdir(agencyDir, {recursive: true});
  await writeFile(path.join(agencyDir, "settings.yaml"), content);
}
