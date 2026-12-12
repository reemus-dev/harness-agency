import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {afterEach, expect, test, vi} from "vitest";
import {getPackageDir} from "@earendil-works/pi-coding-agent";
import {AGENCY_PACKAGE_NAME} from "../constants.js";
import {
  BUILTIN_EXTENSIONS,
  resolveExtensionSelection,
} from "./extension-selection.js";

const BUILTIN_PATHS = BUILTIN_EXTENSIONS.map((name) => `builtin:${name}`);

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, {recursive: true, force: true})),
  );
});

test.each([
  {
    label: "an untrusted project, retaining builtins",
    flag: undefined,
    projectTrusted: false,
    trusted: false,
    builtinPaths: BUILTIN_PATHS,
  },
  {
    label: "approval overrides distrust, respecting disabled builtins",
    flag: "--approve",
    projectTrusted: false,
    trusted: true,
    disabledBuiltins: ["-builtin:mcp"],
    builtinPaths: BUILTIN_PATHS.slice(0, -1),
  },
  {
    label: "explicit denial wins, explicitly including a disabled builtin",
    flag: "--no-approve",
    projectTrusted: true,
    trusted: false,
    disabledBuiltins: ["-builtin:mcp"],
    includeBuiltins: ["builtin:mcp"],
    builtinPaths: BUILTIN_PATHS.slice(0, -1),
  },
  {
    label: "a trusted project, excluding a builtin",
    flag: undefined,
    projectTrusted: true,
    trusted: true,
    excludeBuiltins: ["builtin:mcp"],
    builtinPaths: BUILTIN_PATHS.slice(0, -1),
  },
  {
    label: "an untrusted project, explicitly including with base none",
    flag: undefined,
    projectTrusted: false,
    trusted: false,
    base: "none" as const,
    includeBuiltins: ["builtin:mcp"],
    builtinPaths: [],
  },
  {
    label: "a trusted project, builtin exclusion overrides inclusion",
    flag: undefined,
    projectTrusted: true,
    trusted: true,
    includeBuiltins: ["builtin:codemode"],
    excludeBuiltins: ["builtin:codemode"],
    builtinPaths: BUILTIN_PATHS.filter(
      (source) => source !== "builtin:codemode",
    ),
  },
])(
  "discovers without execution in the primary environment: $label",
  async ({
    flag,
    projectTrusted,
    trusted,
    base,
    disabledBuiltins = [],
    includeBuiltins = [],
    excludeBuiltins = [],
    builtinPaths,
  }) => {
    const root = await realpath(
      await mkdtemp(path.join(tmpdir(), "ag-discovery-")),
    );
    roots.push(root);
    const cwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const agency = path.join(root, "agency.ts");
    const unwanted = path.join(agentDir, "extensions", "unwanted.ts");
    const disabled = path.join(agentDir, "extensions", "disabled.ts");
    const global = path.join(agentDir, "extensions", "global.ts");
    const project = path.join(cwd, ".pi", "extensions", "project.ts");
    const extra = path.join(root, "extra.ts");
    const packageExtension = path.join(root, "package", "index.ts");
    const marker = path.join(root, "executed");
    for (const file of [
      agency,
      path.join(root, "builtin:mcp"),
      unwanted,
      disabled,
      global,
      project,
      extra,
      packageExtension,
    ]) {
      await mkdir(path.dirname(file), {recursive: true});
      await writeFile(
        file,
        `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed'); export default () => {};`,
      );
    }
    const alias = path.join(root, "unwanted-alias.ts");
    await symlink(unwanted, alias);
    await writeFile(
      path.join(root, "package", "package.json"),
      JSON.stringify({name: "fixture", pi: {extensions: ["index.ts"]}}),
    );
    await mkdir(path.join(agentDir, "skills", "companion"), {recursive: true});
    await mkdir(path.join(agentDir, "prompts"), {recursive: true});
    await mkdir(path.join(agentDir, "themes"), {recursive: true});
    await writeFile(
      path.join(agentDir, "skills", "companion", "SKILL.md"),
      "---\nname: companion\ndescription: Companion\n---\n",
    );
    await writeFile(path.join(agentDir, "prompts", "companion.md"), "Prompt");
    await writeFile(path.join(agentDir, "themes", "companion.json"), "{}");
    await writeFile(
      path.join(agentDir, "settings.json"),
      JSON.stringify({
        extensions: ["-extensions/disabled.ts", ...disabledBuiltins],
        packages: [path.join(root, "package")],
      }),
    );
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    vi.stubEnv("PI_OFFLINE", "");
    const previousCwd = process.cwd();
    process.chdir(root);
    try {
      const result = await resolveExtensionSelection({
        cwd,
        agencyExtensionPath: agency,
        selection: {
          base: base ?? "all",
          include: [extra, unwanted, ...includeBuiltins],
          exclude: [alias, agency, ...excludeBuiltins],
        },
        flags: ["--offline", ...(flag ? [flag] : [])],
        projectTrusted,
      });
      expect(result).toEqual({
        argv: [
          "--no-extensions",
          "-e",
          extra,
          ...includeBuiltins.flatMap((source) =>
            excludeBuiltins.includes(source) ? [] : ["-e", source],
          ),
          "-e",
          agency,
          ...(base === "none"
            ? []
            : [
                ...(trusted ? ["-e", project] : []),
                "-e",
                global,
                "-e",
                packageExtension,
                ...builtinPaths.flatMap((source) => ["-e", source]),
              ]),
        ],
        trustFlag: trusted ? "--approve" : "--no-approve",
      });
      expect(process.env.PI_OFFLINE).toBe("");
      await expect(readFile(marker)).rejects.toMatchObject({code: "ENOENT"});
    } finally {
      process.chdir(previousCwd);
    }
  },
);

test("names the built-in extensions of the installed Pi", async () => {
  // The installed package holds Pi's own list on disk but does not export it.
  const {builtInExtensions} = (await import(
    pathToFileURL(path.join(getPackageDir(), "dist", "extensions", "index.js"))
      .href
  )) as typeof import("@earendil-works/pi-coding-agent/dist/extensions/index.js");

  expect(BUILTIN_EXTENSIONS).toEqual(
    builtInExtensions.flatMap((extension) =>
      typeof extension !== "function" && extension.builtin
        ? [extension.name]
        : [],
    ),
  );
});

test("passes include sources through unchanged and keeps the Agency Pi loads", async () => {
  const sources = [
    "./relative.ts",
    "npm:@scope/extensions@^2.0.0",
    "git:github.com/example/extensions@main",
  ];

  await expect(
    resolveExtensionSelection({
      cwd: "/tmp/project",
      agencyExtensionPath: "/tmp/agency.ts",
      selection: {base: "all", include: sources},
      flags: [],
      projectTrusted: false,
    }),
  ).resolves.toEqual({
    argv: sources.flatMap((source) => ["-e", source]),
  });
});

test("disables discovery and loads only Agency for an empty explicit selection", async () => {
  await expect(
    resolveExtensionSelection({
      cwd: "/tmp/project",
      agencyExtensionPath: "/tmp/agency.ts",
      selection: {base: "none"},
      flags: [],
      projectTrusted: false,
    }),
  ).resolves.toEqual({argv: ["--no-extensions", "-e", "/tmp/agency.ts"]});
});

test("loads Agency after the includes, without duplicates or a second Agency path", async () => {
  await expect(
    resolveExtensionSelection({
      cwd: "/tmp/project",
      agencyExtensionPath: "/tmp/agency.ts",
      selection: {
        base: "none",
        include: [
          "./tools.ts",
          "/tmp/permissions.ts",
          "/tmp/agency.ts",
          "./tools.ts",
        ],
      },
      flags: [],
      projectTrusted: false,
    }),
  ).resolves.toEqual({
    argv: [
      "--no-extensions",
      "-e",
      "./tools.ts",
      "-e",
      "/tmp/permissions.ts",
      "-e",
      "/tmp/agency.ts",
    ],
  });
});

test("adds nothing for default discovery", async () => {
  await expect(
    resolveExtensionSelection({
      cwd: "/tmp/project",
      agencyExtensionPath: "/tmp/agency.ts",
      selection: {base: "default"},
      flags: [],
      projectTrusted: false,
    }),
  ).resolves.toEqual({argv: []});
});

test.each(["-e", "--extension", "--no-extensions", "-ne"])(
  "rejects conflicting extension flag %s",
  async (flag) => {
    await expect(
      resolveExtensionSelection({
        cwd: "/tmp/project",
        agencyExtensionPath: "/tmp/agency.ts",
        selection: {base: "none"},
        flags: [flag],
        projectTrusted: false,
      }),
    ).rejects.toThrow("Configure child extensions through pi.extensions");
  },
);

test("excludes every resource from a versioned npm package without executing it", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "ag-npm-")));
  roots.push(root);
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const agency = path.join(root, "agency.ts");
  const packageDir = path.join(
    agentDir,
    "npm",
    "node_modules",
    "@scope",
    "name",
  );
  const marker = path.join(root, "executed");
  const remainingSkill = path.join(agentDir, "skills", "remaining", "SKILL.md");
  const remainingPrompt = path.join(agentDir, "prompts", "remaining.md");
  const remainingTheme = path.join(agentDir, "themes", "remaining.json");

  await createResourcePackage(packageDir, "@scope/name", marker);
  await mkdir(path.dirname(remainingSkill), {recursive: true});
  await mkdir(path.dirname(remainingPrompt), {recursive: true});
  await mkdir(path.dirname(remainingTheme), {recursive: true});
  await writeFile(
    remainingSkill,
    "---\nname: remaining\ndescription: Remaining\n---\n",
  );
  await writeFile(remainingPrompt, "Remaining prompt");
  await writeFile(remainingTheme, "{}");
  await writeFile(
    path.join(agentDir, "settings.json"),
    JSON.stringify({packages: ["npm:@scope/name@^1.0.0"]}),
  );
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

  const result = await resolveExtensionSelection({
    cwd,
    agencyExtensionPath: agency,
    selection: {base: "all", exclude: ["npm:@scope/name"]},
    flags: ["--offline"],
    projectTrusted: true,
  });

  expect(result.trustFlag).toBe("--approve");
  expect(result.argv.slice(0, 6)).toEqual([
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "-e",
    agency,
  ]);
  expect(result.argv).toEqual(
    expect.arrayContaining([
      "--skill",
      remainingSkill,
      "--prompt-template",
      remainingPrompt,
      "--theme",
      remainingTheme,
    ]),
  );
  expect(result.argv.join("\n")).not.toContain(packageDir);
  await expect(readFile(marker)).rejects.toMatchObject({code: "ENOENT"});
});

test("excludes every resource resolved from a local package directory", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "ag-local-")));
  roots.push(root);
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const agency = path.join(root, "agency.ts");
  const packageDir = path.join(root, "package");

  await createResourcePackage(packageDir, "local-fixture");
  await mkdir(agentDir, {recursive: true});
  await writeFile(
    path.join(agentDir, "settings.json"),
    JSON.stringify({packages: [packageDir]}),
  );
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

  const result = await resolveExtensionSelection({
    cwd,
    agencyExtensionPath: agency,
    selection: {base: "all", exclude: [packageDir]},
    flags: ["--offline"],
    projectTrusted: true,
  });

  expect(result.trustFlag).toBe("--approve");
  expect(result.argv.slice(0, 6)).toEqual([
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "-e",
    agency,
  ]);
  expect(result.argv.join("\n")).not.toContain(packageDir);
});

test.each([
  {configured: "its package folder", entry: "."},
  {configured: "its entry file", entry: "src/index.ts"},
])(
  "puts the child's Agency in the place of the one installed by $configured",
  async ({entry}) => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "ag-copy-")));
    roots.push(root);
    const agentDir = path.join(root, "agent");
    const agency = path.join(root, "agency.ts");
    const installedAgency = path.join(root, "installed-agency");
    const disabledAgency = path.join(root, "disabled-agency");
    const [excluded, before, after] = ["excluded", "before", "after"].map(
      (name) => path.join(root, name),
    ) as [string, string, string];

    await createResourcePackage(installedAgency, AGENCY_PACKAGE_NAME);
    await mkdir(path.join(installedAgency, "src"));
    await writeFile(
      path.join(installedAgency, "src", "index.ts"),
      "export default () => {};",
    );
    await createResourcePackage(disabledAgency, AGENCY_PACKAGE_NAME);
    for (const dir of [excluded, before, after]) {
      await createResourcePackage(dir, path.basename(dir));
    }
    await mkdir(agentDir, {recursive: true});
    await writeFile(
      path.join(agentDir, "settings.json"),
      JSON.stringify({
        packages: [
          {source: disabledAgency, extensions: []},
          excluded,
          before,
          path.join(installedAgency, entry),
          after,
        ],
      }),
    );
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

    const result = await resolveExtensionSelection({
      cwd: path.join(root, "project"),
      agencyExtensionPath: agency,
      replaceInstalledAgency: true,
      selection: {base: "default", exclude: [excluded]},
      flags: ["--offline"],
      projectTrusted: false,
    });

    const extensions = result.argv.flatMap((arg, index) =>
      result.argv[index - 1] === "-e" && !arg.startsWith("builtin:")
        ? [arg]
        : [],
    );
    expect(result.argv[0]).toBe("--no-extensions");
    expect(extensions).toEqual([
      path.join(before, "extension.ts"),
      agency,
      path.join(after, "extension.ts"),
    ]);
  },
);

test("rejects remote includes during filtered offline preparation", async () => {
  await expect(
    resolveExtensionSelection({
      cwd: "/tmp/project",
      agencyExtensionPath: "/tmp/agency.ts",
      selection: {
        base: "none",
        include: ["npm:package-that-must-not-be-fetched"],
        exclude: ["./missing.ts"],
      },
      flags: ["--offline"],
      projectTrusted: false,
    }),
  ).rejects.toThrow(
    "Remote extension includes cannot be combined with exclusions in offline mode",
  );
});

test("excludes configured local package resources absent from its manifest", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "ag-filter-")));
  roots.push(root);
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const packageDir = path.join(root, "package");
  const extension = path.join(packageDir, "extension.ts");
  const skill = path.join(packageDir, "skills", "filtered", "SKILL.md");

  await mkdir(path.dirname(skill), {recursive: true});
  await mkdir(agentDir, {recursive: true});
  await writeFile(
    path.join(packageDir, "package.json"),
    JSON.stringify({
      name: "filtered-package",
      pi: {extensions: ["extension.ts"]},
    }),
  );
  await writeFile(extension, "export default () => {};");
  await writeFile(skill, "---\nname: filtered\ndescription: Filtered\n---\n");
  await writeFile(
    path.join(agentDir, "settings.json"),
    JSON.stringify({
      packages: [{source: packageDir, skills: ["+skills/filtered"]}],
    }),
  );
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

  const result = await resolveExtensionSelection({
    cwd,
    agencyExtensionPath: path.join(root, "agency.ts"),
    selection: {base: "all", exclude: [packageDir]},
    flags: ["--offline"],
    projectTrusted: false,
  });

  expect(result.argv.join("\n")).not.toContain(packageDir);
});

test.each([
  "git:github.com/example/extensions",
  "github:example/extensions",
  "https://example.com/extensions.git",
  "ssh://git@example.com/extensions.git",
])("rejects unsupported remote exclusion %s", async (source) => {
  await expect(
    resolveExtensionSelection({
      cwd: "/tmp/project",
      agencyExtensionPath: "/tmp/agency.ts",
      selection: {base: "all", exclude: [source]},
      flags: ["--offline"],
      projectTrusted: false,
    }),
  ).rejects.toThrow("Use a builtin: identifier, npm: source, or local path");
});

async function createResourcePackage(
  packageDir: string,
  name: string,
  executionMarker?: string,
): Promise<void> {
  const extension = path.join(packageDir, "extension.ts");
  const skill = path.join(packageDir, "skills", "fixture", "SKILL.md");
  const prompt = path.join(packageDir, "prompt.md");
  const theme = path.join(packageDir, "theme.json");

  await mkdir(path.dirname(skill), {recursive: true});
  await writeFile(
    path.join(packageDir, "package.json"),
    JSON.stringify({
      name,
      version: "1.2.3",
      pi: {
        extensions: ["extension.ts"],
        skills: ["skills/fixture"],
        prompts: ["prompt.md"],
        themes: ["theme.json"],
      },
    }),
  );
  await writeFile(
    extension,
    executionMarker
      ? `import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(executionMarker)}, "executed"); export default () => {};`
      : "export default () => {};",
  );
  await writeFile(skill, "---\nname: fixture\ndescription: Fixture\n---\n");
  await writeFile(prompt, "Fixture prompt");
  await writeFile(theme, "{}");
}
