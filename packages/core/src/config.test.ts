import {mkdir, mkdtemp, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import {loadAgencyConfig} from "./config.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("agency config loading", () => {
  test.each(["tools", "skills"] as const)(
    "resolves %s defaults below agent properties without merging maps",
    async (field) => {
      const root = await tempRoot();
      const cwd = path.join(root, "project");
      const globalDefaults = {
        tools: {exclude: ["global-excluded"]},
        skills: {base: "all", exclude: ["global-excluded"]},
      };
      const projectDefault =
        field === "tools"
          ? {include: ["project-included"]}
          : {base: "none", include: ["project-included"]};
      const globalAgent =
        field === "tools"
          ? {exclude: ["agent-excluded"]}
          : {base: "all", exclude: ["agent-excluded"]};
      const projectAgent = field === "tools" ? {} : {base: "default"};
      const ids = [
        "inherited",
        "global-explicit",
        "project-explicit",
        "invalid",
      ];
      const base = {
        mode: "all",
        models: [{model: "default", thinking: "default"}],
      };
      await Promise.all(
        ids.map((id) => writeAgent(root, `${id}.md`, "prompt")),
      );
      await writeSettings(
        root,
        JSON.stringify({
          ...globalDefaults,
          agents: {
            inherited: base,
            "global-explicit": {...base, [field]: globalAgent},
            "project-explicit": {...base, [field]: globalAgent},
            invalid: {...base, [field]: globalAgent},
          },
        }),
      );
      await writeSettings(
        cwd,
        JSON.stringify({
          [field]: projectDefault,
          agents: {
            "global-explicit": {description: "Project description"},
            "project-explicit": {[field]: projectAgent},
            invalid: {[field]: null},
          },
        }),
      );

      const config = await loadAgencyConfig({cwd, homedir: root});
      const settings = Object.fromEntries(
        config.agents.map((agent) => [agent.id, agent.settings]),
      );
      expect(settings.inherited?.[field]).toEqual(projectDefault);
      expect(settings["global-explicit"]?.[field]).toEqual(globalAgent);
      expect(settings["project-explicit"]?.[field]).toEqual(projectAgent);
      const other = field === "tools" ? "skills" : "tools";
      for (const agent of config.agents)
        expect(agent.settings[other]).toEqual(globalDefaults[other]);
      expect(config.invalidAgents.map((agent) => agent.id)).toEqual([
        "invalid",
      ]);
    },
  );

  test("leaves resource selection omitted when no defaults or agent properties are supplied", async () => {
    const root = await tempRoot();
    await writeAgent(root, "plain.md", "prompt");
    await writeSettings(root, agentSettingsYaml("plain", {mode: "all"}));
    const config = await loadAgencyConfig({
      cwd: path.join(root, "project"),
      homedir: root,
    });
    expect(config.agents).toHaveLength(1);
    expect(config.agents[0]?.settings.tools).toBeUndefined();
    expect(config.agents[0]?.settings.skills).toBeUndefined();
  });

  test.each(["tools", "skills"] as const)(
    "rejects malformed top-level %s even when an agent overrides it",
    async (field) => {
      const root = await tempRoot();
      await writeSettings(
        root,
        JSON.stringify({
          [field]: field === "tools" ? {base: "all"} : {include: ["read"]},
          agents: {agent: {[field]: field === "tools" ? {} : {base: "all"}}},
        }),
      );
      await expect(
        loadAgencyConfig({cwd: path.join(root, "project"), homedir: root}),
      ).rejects.toThrow("Invalid agency settings");
    },
  );

  test.each(["tools", "skills", "extensions"])(
    "validates %s resource maps at config loading",
    async (field) => {
      const root = await tempRoot();
      const values = [
        "all",
        "[]",
        field === "tools" ? "{base: default}" : "{include: [read]}",
        field === "tools" ? "{include: [3]}" : "{base: inherit}",
        field === "tools"
          ? "{exclude: [read], extra: true}"
          : "{base: all, extra: true}",
        field === "tools" ? "{}" : "{base: default}",
        field === "tools"
          ? "{exclude: [read]}"
          : "{base: all, exclude: [read]}",
        field === "tools"
          ? "{include: [read]}"
          : "{base: none, include: [read]}",
      ];
      await Promise.all(
        values.map((_, i) => writeAgent(root, `agent-${i}.md`, "prompt")),
      );
      await writeSettings(
        root,
        "agents:\n" +
          values
            .map(
              (value, i) =>
                `  agent-${i}:\n    mode: all\n    models: [{model: default, thinking: default}]\n    ${field}: ${value}\n`,
            )
            .join(""),
      );
      const config = await loadAgencyConfig({
        cwd: path.join(root, "project"),
        homedir: root,
      });
      expect(config.invalidAgents).toHaveLength(5);
      expect(config.agents.map((agent) => agent.id)).toEqual([
        "agent-5",
        "agent-6",
        "agent-7",
      ]);
    },
  );
  test("returns empty config when agency dirs do not exist", async () => {
    const root = await tempRoot();

    await expect(
      loadAgencyConfig({cwd: path.join(root, "project"), homedir: root}),
    ).resolves.toMatchObject({
      settings: {},
      agents: [],
      invalidAgents: [],
    });
  });

  test("recursively matches filename IDs to settings and uses the entire Markdown as the prompt", async () => {
    const root = await tempRoot();
    const cwd = path.join(root, "project");
    const prompt =
      "---\nname: Prompt content, not config\n---\nScout deeply.\n";

    await writeAgent(root, "research/scout.MD", prompt);
    await writeSettings(
      root,
      agentSettingsYaml("scout", {
        name: "Scout",
        description: "Finds relevant code",
        mode: "all",
      }),
    );

    const config = await loadAgencyConfig({cwd, homedir: root});

    expect(config.agents).toMatchObject([
      {
        id: "scout",
        scope: "global",
        path: path.join(
          root,
          ".agents",
          "agency",
          "agents",
          "research",
          "scout.MD",
        ),
        settings: {name: "Scout", description: "Finds relevant code"},
        promptTemplate: prompt,
      },
    ]);
  });

  test("later recursive prompts replace duplicate IDs with a diagnostic", async () => {
    const root = await tempRoot();
    const cwd = path.join(root, "project");
    const firstPath = path.join(agencyDir(root), "agents", "a", "scout.md");
    const lastPath = path.join(agencyDir(root), "agents", "z", "scout.md");

    await writeAgent(root, "z/scout.md", "last prompt");
    await writeAgent(root, "a/scout.md", "first prompt");
    await writeSettings(root, agentSettingsYaml("scout", {mode: "all"}));

    const config = await loadAgencyConfig({cwd, homedir: root});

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
    const root = await tempRoot();
    const cwd = path.join(root, "project");
    const externalAgentsPath = path.join(root, "external-agents");
    const agentsPath = path.join(agencyDir(root), "agents");

    await mkdir(externalAgentsPath, {recursive: true});
    await writeFile(path.join(externalAgentsPath, "escaped.md"), "outside");
    await mkdir(agentsPath, {recursive: true});
    await symlink(
      externalAgentsPath,
      path.join(agentsPath, "linked-agents"),
      "dir",
    );

    const config = await loadAgencyConfig({cwd, homedir: root});

    expect(config.agents).toEqual([]);
  });

  test("loads centralized settings, explicit modes, and post-merge defaults", async () => {
    const root = await tempRoot();
    const cwd = path.join(root, "project");

    await Promise.all([
      writeAgent(root, "primary.md", "Primary prompt"),
      writeAgent(root, "worker.md", "Worker prompt"),
      writeAgent(root, "shared.md", "Shared prompt"),
    ]);
    await writeSettings(
      root,
      [
        "agents:",
        "  primary:",
        "    name: Primary",
        "    mode: primary",
        "    models:",
        "      - model: default",
        "        thinking: default",
        "  worker:",
        "    description: Does delegated work",
        "    mode: subagent",
        "    models:",
        "      - model: openrouter/anthropic/claude-sonnet",
        "        thinking: max",
        "        env:",
        "          MODEL_DEPTH: 7",
        "    variants:",
        "      large:",
        "        description: Difficult work",
        "        models:",
        "          - model: openrouter/anthropic/claude-opus",
        "            thinking: max",
        "    tools: {include: [read, grep], exclude: [bash]}",
        "    skills: {base: none, include: [planning]}",
        "    extensions: {base: none, include: [./permissions.ts]}",
        "    flags: ['--no-skills']",
        "    env:",
        "      WORKER_DEPTH: 2",
        "    metadata:",
        "      team: research",
        "  shared:",
        "    mode: all",
        "    models:",
        "      - model: default",
        "        thinking: default",
        "",
      ].join("\n"),
    );

    const config = await loadAgencyConfig({cwd, homedir: root});

    expect(config.invalidAgents).toEqual([]);
    expect(config.agents.map((agent) => agent.settings.mode)).toEqual([
      "primary",
      "all",
      "subagent",
    ]);
    expect(config.agents[0]?.settings).toEqual({
      name: "Primary",
      mode: "primary",
      models: [{model: "default", thinking: "default", env: {}}],
      variants: {},
      extensions: {base: "default"},
      flags: [],
      env: {},
      metadata: {},
    });
    expect(config.agents[2]?.settings).toMatchObject({
      description: "Does delegated work",
      models: [
        {
          model: "openrouter/anthropic/claude-sonnet",
          thinking: "max",
          env: {MODEL_DEPTH: "7"},
        },
      ],
      extensions: {base: "none", include: ["./permissions.ts"]},
      flags: ["--no-skills"],
      env: {WORKER_DEPTH: "2"},
      metadata: {team: "research"},
    });
  });

  test("shallow-merges agent properties while prompts override independently across scopes", async () => {
    const root = await tempRoot();
    const cwd = path.join(root, "project");

    await writeAgent(root, "planner.md", "global prompt");
    await writeAgent(cwd, "planner.md", "project prompt");
    await writeSettings(
      root,
      [
        "agents:",
        "  planner:",
        "    name: Planner",
        "    mode: all",
        "    models:",
        "      - model: global/model",
        "        thinking: low",
        "    flags: [global]",
        "    tools: {exclude: [bash]}",
        "    env:",
        "      GLOBAL: yes",
        "      SHARED: global",
        "    metadata:",
        "      owner: global",
        "",
      ].join("\n"),
    );
    await writeSettings(
      cwd,
      [
        "agents:",
        "  planner:",
        "    models:",
        "      - model: project/model",
        "        thinking: high",
        "    flags: []",
        "    tools: {include: [read]}",
        "    env:",
        "      PROJECT: yes",
        "    metadata:",
        "      owner: project",
        "",
      ].join("\n"),
    );

    const config = await loadAgencyConfig({cwd, homedir: root});
    const [planner] = config.agents;

    expect(planner).toMatchObject({
      id: "planner",
      scope: "project",
      path: path.join(agencyDir(cwd), "agents", "planner.md"),
      promptTemplate: "project prompt",
      settings: {
        name: "Planner",
        mode: "all",
        models: [{model: "project/model", thinking: "high", env: {}}],
        flags: [],
        env: {PROJECT: "yes"},
        metadata: {owner: "project"},
      },
    });
    expect(planner?.settings.tools).toEqual({include: ["read"]});
    expect(planner?.settings.env).not.toHaveProperty("GLOBAL");
    expect(config.agentOverrides).toHaveLength(1);
  });

  test("excludes invalid and unmatched entries while valid siblings survive", async () => {
    const root = await tempRoot();
    const cwd = path.join(root, "project");
    const settingsPath = path.join(agencyDir(root), "settings.yaml");

    await Promise.all([
      writeAgent(root, "valid.md", "valid prompt"),
      writeAgent(root, "missing-config.md", "orphan prompt"),
      writeAgent(root, "missing-mode.md", "bad prompt"),
      writeAgent(root, "empty-models.md", "bad prompt"),
      writeAgent(root, "bad-entry.md", "bad prompt"),
    ]);
    await writeSettings(
      root,
      [
        "agents:",
        "  valid:",
        "    mode: all",
        "    models:",
        "      - model: default",
        "        thinking: default",
        "  missing-prompt:",
        "    mode: primary",
        "    models:",
        "      - model: default",
        "        thinking: default",
        "  missing-mode:",
        "    models:",
        "      - model: default",
        "        thinking: default",
        "  empty-models:",
        "    mode: all",
        "    models: []",
        "  bad-entry: nope",
        "",
      ].join("\n"),
    );

    const config = await loadAgencyConfig({cwd, homedir: root});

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
    ).toBe(path.join(agencyDir(root), "agents", "missing-config.md"));
    expect(
      config.invalidAgents.find((agent) => agent.id === "missing-prompt")?.path,
    ).toBe(settingsPath);
    expect(
      config.invalidAgents.find((agent) => agent.id === "missing-prompt")
        ?.reason,
    ).toContain(settingsPath);
  });

  test("an invalid project settings entry owns the ID instead of falling back", async () => {
    const root = await tempRoot();
    const cwd = path.join(root, "project");
    const projectSettingsPath = path.join(agencyDir(cwd), "settings.yaml");

    await writeAgent(root, "planner.md", "global prompt");
    await writeSettings(root, agentSettingsYaml("planner", {mode: "all"}));
    await writeSettings(
      cwd,
      ["agents:", "  planner:", "    mode: child", ""].join("\n"),
    );

    const config = await loadAgencyConfig({cwd, homedir: root});

    expect(config.agents).toEqual([]);
    expect(config.invalidAgents).toMatchObject([
      {id: "planner", scope: "project", path: projectSettingsPath},
    ]);
    expect(config.invalidAgents[0]?.reason).toContain("Invalid agent settings");
  });

  test("merges top-level settings and applies replacement-style disabling", async () => {
    const root = await tempRoot();
    const cwd = path.join(root, "project");

    await writeAgent(root, "planner.md", "plan");
    await writeAgent(root, "reviewer.md", "review");
    await writeSettings(
      root,
      [
        "defaultAgent: planner",
        "disableAgents: [planner]",
        centralEntries(["planner", "reviewer"]),
        "",
      ].join("\n"),
    );
    await writeSettings(cwd, "disableAgents: [reviewer]\n");

    const config = await loadAgencyConfig({cwd, homedir: root});

    expect(config.settings).toEqual({
      defaultAgent: "planner",
      disableAgents: ["reviewer"],
    });
    expect(config.agents.map((agent) => agent.id)).toEqual(["planner"]);
  });

  test("throws for invalid YAML and invalid settings envelopes", async () => {
    const yamlRoot = await tempRoot();
    const yamlCwd = path.join(yamlRoot, "project");
    await writeSettings(yamlRoot, "defaultAgent: [broken\n");

    await expect(
      loadAgencyConfig({cwd: yamlCwd, homedir: yamlRoot}),
    ).rejects.toThrow(/Invalid agency settings YAML/u);

    const envelopeRoot = await tempRoot();
    const envelopeCwd = path.join(envelopeRoot, "project");
    await writeSettings(envelopeRoot, "agents: []\n");

    await expect(
      loadAgencyConfig({cwd: envelopeCwd, homedir: envelopeRoot}),
    ).rejects.toThrow(/Invalid agency settings in/u);
  });
});

async function tempRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "agency-config-"));
  tempDirs.push(root);
  return root;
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
    "    models:",
    "      - model: default",
    "        thinking: default",
    "",
  ].join("\n");
}

function centralEntries(ids: readonly string[]) {
  return [
    "agents:",
    ...ids.flatMap((id) => [
      `  ${id}:`,
      "    mode: all",
      "    models:",
      "      - model: default",
      "        thinking: default",
    ]),
  ].join("\n");
}

async function writeAgent(baseDir: string, filename: string, content: string) {
  const agentPath = path.join(agencyDir(baseDir), "agents", filename);
  await mkdir(path.dirname(agentPath), {recursive: true});
  await writeFile(agentPath, content);
}

async function writeSettings(baseDir: string, content: string) {
  const dir = agencyDir(baseDir);
  await mkdir(dir, {recursive: true});
  await writeFile(path.join(dir, "settings.yaml"), content);
}

function agencyDir(baseDir: string) {
  return path.join(baseDir, ".agents", "agency");
}
