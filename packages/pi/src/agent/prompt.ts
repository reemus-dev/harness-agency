import {AsyncLocalStorage} from "node:async_hooks";
import {existsSync, readFileSync} from "node:fs";
import {readFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Liquid} from "liquidjs";
import type {Api, Model} from "@earendil-works/pi-ai";
import {
  type BuildSystemPromptOptions,
  type ExtensionContext,
  getDocsPath,
  getExamplesPath,
  getPackageDir,
  getReadmePath,
  type Skill,
  type ToolInfo,
} from "@earendil-works/pi-coding-agent";
import {errorMessage} from "../utils/errors.js";
import {readdirIfExists} from "../utils/filesystem.js";
import {escapeXml} from "../utils/text.js";
import {
  type PromptRenderState,
  registerPromptSection,
} from "./prompt-section.js";
import type {PromptSource} from "./prompt-sources.js";
import {trackPromptSources} from "./prompt-sources.js";
import {stripPrettierDirectives} from "./prompt-text.js";
import type {
  AgencyConfig,
  Agent,
  AgentPromptSubagent,
  AgentPromptTemplateVars,
  PiPackagePaths,
} from "./types.js";

export type {PromptSource} from "./prompt-sources.js";

const TEMPLATE_EXT = ".md";

export type AgentPromptOutput = {
  customPrompt: string;
  sections: Record<string, string>;
};

export type AgentPromptSources = {
  preamble: PromptSource;
  sections: Record<string, PromptSource>;
};

export type AgentPromptRenderParams = {
  ctx: ExtensionContext;
  agent: Agent;
  subagents: readonly Agent[];
  systemPromptOptions: BuildSystemPromptOptions;
  selectedModel: Model<Api> | undefined;
  parentSessionId: string | null;
  selectedTools: readonly string[];
  selectedSkills: readonly Skill[];
  allTools: readonly ToolInfo[];
  onRendered?: (sources: AgentPromptSources) => void;
};

export type AgentPromptRenderer = (
  params: AgentPromptRenderParams,
) => Promise<AgentPromptOutput>;

/** Creates a prompt renderer bound to loaded config and template partials. */
export async function createAgentPromptRenderer(
  config: AgencyConfig,
): Promise<AgentPromptRenderer> {
  const templates = await loadTemplates(config.dirs);
  const templatePaths = new Map(
    [...templates].map(([name, template]) => [name, template.path]),
  );

  function exists(filepath: string) {
    return (
      templates.has(filepath) ||
      (path.isAbsolute(filepath) && existsSync(filepath))
    );
  }

  function prepareFile(filepath: string, text: string) {
    templatePaths.set(filepath, filepath);
    return stripPrettierDirectives(text).trim();
  }

  const liquid = new Liquid({
    fs: {
      exists: async (filepath) => exists(filepath),
      existsSync: exists,
      readFile: async (filepath) =>
        templates.get(filepath)?.text ??
        prepareFile(filepath, await readFile(filepath, "utf8")),
      readFileSync: (filepath) =>
        templates.get(filepath)?.text ??
        prepareFile(filepath, readFileSync(filepath, "utf8")),
      resolve: (root, file) =>
        path.isAbsolute(file) || root === "." ? file : path.join(root, file),
      dirname: (filepath) => path.dirname(filepath),
      sep: path.sep,
    },
    outputDelimiterLeft: "{{#",
    outputDelimiterRight: "#}}",
    tagDelimiterLeft: "{{%",
    tagDelimiterRight: "%}}",
    strictVariables: true,
    strictFilters: true,
    // `if`/`unless`/`default` tolerate undefined despite strictVariables
    lenientIf: true,
    // Liquid truthiness treats "" and [] as truthy, authors expect JS semantics
    jsTruthy: true,
    ownPropertyOnly: true,
    cache: true,
    // greedy: false,
  });

  const renderWithSources = trackPromptSources(liquid, templatePaths);
  const renders = new AsyncLocalStorage<PromptRenderState>();

  registerPromptSection(liquid, renders, templatePaths, renderWithSources);

  return async (params) => {
    try {
      const state: PromptRenderState = {
        agentPath: params.agent.path,
        sections: new Map(),
        sources: {},
        trackSources: params.onRendered !== undefined,
        inSection: false,
      };

      return await renders.run(state, async () => {
        // Globals cross the isolated scope of Liquid's render tag.
        const render = (): Promise<string> => {
          return liquid.parseAndRender(
            stripPrettierDirectives(params.agent.promptTemplate),
            undefined,
            {globals: buildTemplateVars(params)},
          );
        };

        const source = params.onRendered
          ? await renderWithSources(params.agent.path, render)
          : undefined;

        const customPrompt = source ? source.text : await render();
        if (!customPrompt.trim()) {
          throw new SyntaxError("Agent base instructions must not be empty");
        }

        if (source) {
          params.onRendered?.({preamble: source, sections: state.sources});
        }

        return {
          customPrompt,
          sections: Object.fromEntries(state.sections),
        };
      });
    } catch (error) {
      throw new Error(
        `Agency: failed to render agent "${params.agent.id}": ${errorMessage(error)}`,
        {cause: error},
      );
    }
  };
}

/**
 * Loads `.md` partials by extensionless name, with project templates overriding
 * global templates of the same name.
 */
async function loadTemplates(
  paths: AgencyConfig["dirs"],
): Promise<ReadonlyMap<string, {path: string; text: string}>> {
  const partials = new Map<string, {path: string; text: string}>();

  const globalTemplates = await readdirIfExists(paths.global.templatesPath);
  const projectTemplates = await readdirIfExists(paths.project.templatesPath);

  const templateFilePaths: string[] = [
    ...(globalTemplates ?? []),
    ...(projectTemplates ?? []),
  ];

  for (const filepath of templateFilePaths) {
    if (path.extname(filepath) !== TEMPLATE_EXT) {
      continue;
    }

    const name = path.basename(filepath, TEMPLATE_EXT);
    const template = stripPrettierDirectives(
      await readFile(filepath, "utf8"),
    ).trim();
    if (!template) continue;

    partials.set(name, {path: filepath, text: template});
  }

  return partials;
}

/**
 * Builds the variable scope exposed to agent prompt templates. Optional values
 * are `null` rather than `undefined` so they render empty without tripping
 * `strictVariables`.
 */
function buildTemplateVars(
  params: AgentPromptRenderParams,
): AgentPromptTemplateVars {
  const {
    systemPromptOptions,
    selectedModel,
    parentSessionId,
    selectedTools,
    selectedSkills,
    allTools,
  } = params;
  const {toolSnippets = {}, toolGuidelines = {}} = systemPromptOptions;

  const subagents = buildPromptSubagents(params.subagents).toSorted((a, b) =>
    a.id.localeCompare(b.id),
  );
  const skills = selectedSkills.toSorted((a, b) =>
    a.name.localeCompare(b.name),
  );

  return {
    cwd: systemPromptOptions.cwd,
    date: formatLocalDate(new Date()),
    platform: os.platform(),
    homedir: os.homedir(),
    user: os.userInfo().username,
    modelId: selectedModel?.id ?? null,
    modelProvider: selectedModel?.provider ?? null,
    parentSessionId,
    contextFiles: systemPromptOptions.contextFiles ?? [],
    skills,
    skillsXml: renderSkillsXml(skills),
    subagents: subagents,
    subagentsXml: renderSubagentsXml(subagents),
    tools: allTools,
    toolsSelected: selectedTools,
    toolSnippets,
    toolSelectedSnippets: Object.fromEntries(
      Object.entries(toolSnippets).filter(([name]) =>
        selectedTools.includes(name),
      ),
    ),
    toolGuidelines,
    toolsSelectedGuidelines: Object.fromEntries(
      Object.entries(toolGuidelines).filter(([name]) =>
        selectedTools.includes(name),
      ),
    ),
    promptGuidelines: systemPromptOptions.promptGuidelines ?? [],
    appendSystemPrompt: systemPromptOptions.appendSystemPrompt ?? null,
    customSystemPrompt: systemPromptOptions.customPrompt ?? null,
    ...getPiPackagePaths(),
  };
}

// ── Helpers ─────────

function buildPromptSubagents(
  subagents: readonly Agent[],
): readonly AgentPromptSubagent[] {
  return subagents.map((agent) => ({
    id: agent.id,
    name: agent.settings.name ?? null,
    description: agent.settings.description ?? null,
    scope: agent.scope,
    variants: Object.entries(agent.settings.variants).map(([id, variant]) => ({
      id,
      description: variant.description,
    })),
  }));
}

/**
 * Renders the XML for a list of subagents without a root element. Markup must
 * align with session/inspection/context-report.ts.
 */
function renderSubagentsXml(
  subagents: readonly AgentPromptSubagent[],
): string | null {
  if (subagents.length === 0) return null;

  const entries = subagents.map((subagent) => {
    const lines = [
      `<subagent id="${escapeXml(subagent.id.trim())}" scope="${escapeXml(subagent.scope.trim())}">`,
    ];

    const name = subagent.name?.trim();
    if (name) {
      lines.push(`  <name>${escapeXml(name)}</name>`);
    }

    const description = subagent.description?.trim();
    if (description) {
      lines.push(`  <description>${escapeXml(description)}</description>`);
    }

    if (subagent.variants.length > 0) {
      lines.push(`  <variants>`);
      for (const variant of subagent.variants) {
        lines.push(
          `    <variant>`,
          `      <id>${escapeXml(variant.id.trim())}</id>`,
          `      <description>${escapeXml(variant.description.trim())}</description>`,
          `    </variant>`,
        );
      }
      lines.push(`  </variants>`);
    }

    lines.push(`</subagent>`);
    return lines.join("\n");
  });

  return entries.join("\n");
}

/**
 * Renders selected model-invocable skills as XML without a root element. Markup
 * must align with session/inspection/context-report.ts.
 */
function renderSkillsXml(skills: readonly Skill[]): string | null {
  const entries = skills
    .filter((skill) => !skill.disableModelInvocation)
    .map((skill) => {
      return [
        `<skill name="${escapeXml(skill.name.trim())}">`,
        `  <location>${escapeXml(skill.filePath.trim())}</location>`,
        `  <description>${escapeXml(skill.description.trim())}</description>`,
        `</skill>`,
      ].join("\n");
    });

  return entries.length === 0 ? null : entries.join("\n");
}

function formatLocalDate(date: Date) {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// ── Pi Vars ────────

let cachedPaths: PiPackagePaths | undefined;

/**
 * Resolves Pi package paths for the template scope. Resolution depends only on
 * the process environment, so the result is cached for the session.
 */
export function getPiPackagePaths(): PiPackagePaths {
  if (cachedPaths) return cachedPaths;

  // const dir = getPiPackageDir();
  cachedPaths = {
    piPackagePath: getPackageDir(),
    piDocsPath: getDocsPath(),
    piExamplesPath: getExamplesPath(),
    piReadmePath: getReadmePath(),
  };

  return cachedPaths;
}

/*
const PI_PACKAGE_NAME = "@earendil-works/pi-coding-agent";
const require = createRequire(import.meta.url);
*/

/*
/!** Find pi executable on PATH (mirrors `which pi`). *!/
function findPiOnPath(): string | null {
  const pathEntries = process.env.PATH?.split(path.delimiter);
  if (!pathEntries) return null;

  for (const dir of pathEntries) {
    if (!dir) continue;
    const candidate = path.join(dir, "pi");
    if (existsSync(candidate)) return candidate;
  }

  return null;
}

/!**
 * Adapted from the pi source `config.ts` file. Resolves the
 * pi-coding-agent package root. Prefers the globally invoked pi
 * (follow `which pi` → realpath → walk up), falls back to the locally
 * resolved package. Each candidate root is validated against the pi
 * package name so shim binaries cannot anchor to the wrong package.
 *!/
function getPiPackageDir(): string | null {
  const envDir = process.env.PI_PACKAGE_DIR;
  if (envDir) {
    if (envDir === "~") return homedir();
    if (envDir.startsWith("~/")) return homedir() + envDir.slice(1);
    return path.resolve(envDir);
  }

  for (const anchor of resolveAnchors()) {
    const root = findPiPackageRoot(anchor);
    if (root) return root;
  }

  return null;
}

/!**
 * Anchor files to walk up from, in preference order: the globally
 * invoked pi binary, then the locally resolved package.
 *!/
function resolveAnchors(): string[] {
  const anchors: string[] = [];

  const piBin = findPiOnPath();
  if (piBin) {
    try {
      anchors.push(realpathSync(piBin));
    } catch {
      // Broken symlink: fall through to local resolution.
    }
  }

  try {
    anchors.push(require.resolve(PI_PACKAGE_NAME));
  } catch {
    // Package not resolvable from here.
  }

  return anchors;
}

/!** Walks up from an anchor file to the pi package root, if any. *!/
function findPiPackageRoot(anchor: string): string | null {
  let dir = path.dirname(anchor);
  while (dir !== path.dirname(dir)) {
    if (isPiPackageRoot(dir)) return dir;
    dir = path.dirname(dir);
  }

  return null;
}

/!** Whether the directory holds the pi-coding-agent package manifest. *!/
function isPiPackageRoot(dir: string): boolean {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(path.join(dir, "package.json"), "utf8"),
    );
    return (
      typeof manifest === "object" &&
      manifest !== null &&
      "name" in manifest &&
      manifest.name === PI_PACKAGE_NAME
    );
  } catch {
    return false;
  }
}
*/
