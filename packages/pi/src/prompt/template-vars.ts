import os from "node:os";
import type {Api, Model} from "@earendil-works/pi-ai";
import {
  type BuildSystemPromptOptions,
  getDocsPath,
  getExamplesPath,
  getPackageDir,
  getReadmePath,
  type Skill,
  type ToolInfo,
} from "@earendil-works/pi-coding-agent";
import type {AgencyConfigScope, Agent} from "@reemus/harness-agency-core";
import {escapeXml} from "@reemus/harness-agency-core/utils/text";

type PiContextFile = NonNullable<
  BuildSystemPromptOptions["contextFiles"]
>[number];

/**
 * Filesystem paths into the installed pi-coding-agent package. All null when
 * the package cannot be located.
 */
type PiPackagePaths = {
  piPackagePath: string | null;
  piDocsPath: string | null;
  piExamplesPath: string | null;
  piReadmePath: string | null;
};

type AgentPromptSubagentVariant = {
  id: string;
  description: string;
};

type AgentPromptSubagent = {
  id: string;
  name: string | null;
  description: string | null;
  scope: AgencyConfigScope;
  variants: readonly AgentPromptSubagentVariant[];
};

export type AgentPromptTemplateVars = {
  cwd: string;
  date: string;
  platform: NodeJS.Platform;
  homedir: string;
  user: string;
  modelId: string | null;
  modelProvider: string | null;
  parentSessionId: string | null;
  contextFiles: readonly PiContextFile[];
  skills: readonly Skill[];
  skillsXml: string | null;
  tools: readonly ToolInfo[];
  toolsSelected: readonly string[];
  toolSnippets: Readonly<Record<string, string>>;
  toolSelectedSnippets: Readonly<Record<string, string>>;
  toolGuidelines: Readonly<Record<string, readonly string[]>>;
  toolsSelectedGuidelines: Readonly<Record<string, readonly string[]>>;
  promptGuidelines: readonly string[];
  subagents: readonly AgentPromptSubagent[];
  subagentsXml: string | null;
  appendSystemPrompt: string | null;
  customSystemPrompt: string | null;
} & PiPackagePaths;

export type TemplateVarsParams = {
  systemPromptOptions: BuildSystemPromptOptions;
  subagents: readonly Agent[];
  selectedModel: Model<Api> | undefined;
  parentSessionId: string | null;
  selectedTools: readonly string[];
  selectedSkills: readonly Skill[];
  allTools: readonly ToolInfo[];
};

/**
 * Builds the variable scope exposed to agent prompt templates. Optional values
 * are `null` rather than `undefined` so they render empty without tripping
 * `strictVariables`.
 */
export function buildTemplateVars(
  params: TemplateVarsParams,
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
    subagents,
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
function getPiPackagePaths(): PiPackagePaths {
  if (cachedPaths) return cachedPaths;

  cachedPaths = {
    piPackagePath: getPackageDir(),
    piDocsPath: getDocsPath(),
    piExamplesPath: getExamplesPath(),
    piReadmePath: getReadmePath(),
  };

  return cachedPaths;
}
