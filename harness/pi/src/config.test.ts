import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, describe, expect, test} from "vitest";
import {loadAgencyConfig} from "@reemus/harness-agency-core";
import {AGENT_DIR_FLAG_MESSAGE, PiHarnessSchemas} from "./config.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("Pi's settings", () => {
  test.each(["tools", "skills"] as const)(
    "resolves pi.%s defaults below agent properties without merging maps",
    async (field) => {
      const {globalDir, projectDir, load} = await tempAgency();
      const key = `pi.${field}`;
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
        "pi.models": [{model: "default", thinking: "default"}],
      };
      await Promise.all(
        ids.map((id) => writeAgent(globalDir, `${id}.md`, "prompt")),
      );
      await writeSettings(
        globalDir,
        JSON.stringify({
          "pi.tools": globalDefaults.tools,
          "pi.skills": globalDefaults.skills,
          agents: {
            inherited: base,
            "global-explicit": {...base, [key]: globalAgent},
            "project-explicit": {...base, [key]: globalAgent},
            invalid: {...base, [key]: globalAgent},
          },
        }),
      );
      await writeSettings(
        projectDir,
        JSON.stringify({
          [key]: projectDefault,
          agents: {
            "global-explicit": {description: "Project description"},
            "project-explicit": {[key]: projectAgent},
            invalid: {[key]: null},
          },
        }),
      );

      const config = await load();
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
    const {globalDir, load} = await tempAgency();
    await writeAgent(globalDir, "plain.md", "prompt");
    await writeSettings(
      globalDir,
      "agents:\n  plain:\n    mode: all\n    pi.models: [{model: default, thinking: default}]\n",
    );

    const config = await load();

    expect(config.agents).toHaveLength(1);
    expect(config.agents[0]?.settings.tools).toBeUndefined();
    expect(config.agents[0]?.settings.skills).toBeUndefined();
  });

  test.each(["tools", "skills"] as const)(
    "rejects malformed top-level pi.%s even when an agent overrides it",
    async (field) => {
      const {globalDir, load} = await tempAgency();
      const key = `pi.${field}`;
      await writeSettings(
        globalDir,
        JSON.stringify({
          [key]: field === "tools" ? {base: "all"} : {include: ["read"]},
          agents: {agent: {[key]: field === "tools" ? {} : {base: "all"}}},
        }),
      );

      await expect(load()).rejects.toThrow("Invalid Agency settings");
    },
  );

  test.each(["tools", "skills", "extensions"])(
    "validates pi.%s resource maps at config loading",
    async (field) => {
      const {globalDir, load} = await tempAgency();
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
        values.map((_, i) => writeAgent(globalDir, `agent-${i}.md`, "prompt")),
      );
      await writeSettings(
        globalDir,
        "agents:\n" +
          values
            .map(
              (value, i) =>
                `  agent-${i}:\n    mode: all\n    pi.models: [{model: default, thinking: default}]\n    pi.${field}: ${value}\n`,
            )
            .join(""),
      );

      const config = await load();

      expect(config.invalidAgents).toHaveLength(5);
      expect(config.agents.map((agent) => agent.id)).toEqual([
        "agent-5",
        "agent-6",
        "agent-7",
      ]);
    },
  );

  test("rejects an agent whose pi.flags choose Pi's config folder", async () => {
    const {globalDir, load} = await tempAgency();
    const flags = {
      separate: "['--agent-dir', '/other']",
      joined: "['--agent-dir=/other']",
      plain: "['--offline']",
    };
    await Promise.all(
      Object.keys(flags).map((id) => writeAgent(globalDir, `${id}.md`, "p")),
    );
    await writeSettings(
      globalDir,
      "agents:\n" +
        Object.entries(flags)
          .map(
            ([id, value]) =>
              `  ${id}:\n    mode: all\n    pi.models: [{model: default, thinking: default}]\n    pi.flags: ${value}\n`,
          )
          .join(""),
    );

    const config = await load();

    expect(config.agents.map((agent) => agent.id)).toEqual(["plain"]);
    expect(config.invalidAgents.map(({id}) => id).toSorted()).toEqual([
      "joined",
      "separate",
    ]);
    for (const {reason} of config.invalidAgents) {
      expect(reason).toContain(AGENT_DIR_FLAG_MESSAGE);
    }
  });

  test("loads model targets, variants, and post-merge defaults", async () => {
    const {globalDir, load} = await tempAgency();

    await Promise.all([
      writeAgent(globalDir, "primary.md", "Primary prompt"),
      writeAgent(globalDir, "worker.md", "Worker prompt"),
    ]);
    await writeSettings(
      globalDir,
      [
        "agents:",
        "  primary:",
        "    name: Primary",
        "    mode: primary",
        "    pi.models:",
        "      - model: default",
        "        thinking: default",
        "  worker:",
        "    description: Does delegated work",
        "    mode: subagent",
        "    pi.models:",
        "      - model: openrouter/anthropic/claude-sonnet",
        "        thinking: max",
        "        env:",
        "          MODEL_DEPTH: 7",
        "    pi.variants:",
        "      large:",
        "        description: Difficult work",
        "        models:",
        "          - model: openrouter/anthropic/claude-opus",
        "            thinking: max",
        "    pi.tools: {include: [read, grep], exclude: [bash]}",
        "    pi.skills: {base: none, include: [planning]}",
        "    pi.extensions: {base: none, include: [./permissions.ts]}",
        "    pi.flags: ['--no-skills']",
        "    pi.env:",
        "      WORKER_DEPTH: 2",
        "    metadata:",
        "      team: research",
        "",
      ].join("\n"),
    );

    const config = await load();

    expect(config.invalidAgents).toEqual([]);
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
    expect(config.agents[1]?.settings).toMatchObject({
      description: "Does delegated work",
      models: [
        {
          model: "openrouter/anthropic/claude-sonnet",
          thinking: "max",
          env: {MODEL_DEPTH: "7"},
        },
      ],
      variants: {
        large: {
          description: "Difficult work",
          models: [
            {
              model: "openrouter/anthropic/claude-opus",
              thinking: "max",
              env: {},
            },
          ],
        },
      },
      tools: {include: ["read", "grep"], exclude: ["bash"]},
      skills: {base: "none", include: ["planning"]},
      extensions: {base: "none", include: ["./permissions.ts"]},
      flags: ["--no-skills"],
      env: {WORKER_DEPTH: "2"},
      metadata: {team: "research"},
    });
  });
});

/** A scratch global folder and project, with neither folder created. */
async function tempAgency() {
  const root = await mkdtemp(path.join(tmpdir(), "agency-pi-config-"));
  tempDirs.push(root);

  const globalDir = path.join(root, "global");
  const cwd = path.join(root, "project");
  return {
    globalDir,
    projectDir: path.join(cwd, ".agents", "agency"),
    load: () =>
      loadAgencyConfig({
        cwd,
        globalDir,
        harness: PiHarnessSchemas,
        projectTrusted: true,
      }),
  };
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
