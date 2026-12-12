import {homedir} from "node:os";
import path from "node:path";
import picomatch from "picomatch";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  Skill,
  Theme,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";
import {visibleWidth, wrapTextWithAnsi} from "@earendil-works/pi-tui";
import type {Agent} from "../../config.js";
import type {ContextFileObserver} from "../inspection/context-files.js";
import {resolveSkills} from "../resolution.js";
import type {AgentRuntime} from "../runtime.js";
import {RESOURCES_COMMAND_NAME} from "./names.js";

type RuntimeGetter = () => AgentRuntime | undefined;
type SourceInfo = ToolInfo["sourceInfo"];
type SlashCommand = ReturnType<ExtensionAPI["getCommands"]>[number];
type SourcedResource = {sourceInfo: SourceInfo};

const SECTION_ICONS = {
  skills: "󰘦",
  tools: "󰒓",
  subagents: "󰚩",
  extensions: "󰏗",
  context: "󰈔",
  commands: "",
} as const;

export function registerResourcesCommand(
  pi: ExtensionAPI,
  getRuntime: RuntimeGetter,
  contextFiles: Pick<ContextFileObserver, "lastTurn">,
) {
  pi.registerCommand(RESOURCES_COMMAND_NAME, {
    description: "Show resources available to the current Agency agent",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        buildResourcesReport(pi, ctx, getRuntime(), contextFiles.lastTurn),
        "info",
      );
    },
  });
}

function buildResourcesReport(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  runtime: AgentRuntime | undefined,
  lastTurnFiles: ContextFileObserver["lastTurn"],
): string {
  const activeAgent = runtime?.getActiveAgent();
  const promptOptions = ctx.getSystemPromptOptions();
  const skills = (promptOptions.skills ?? []).toSorted(compareByName);
  const tools = pi.getAllTools().toSorted(compareByName);
  const commands = pi
    .getCommands()
    .filter((command) => command.source === "extension")
    .toSorted(compareCommands);

  return [
    ctx.ui.theme.fg("success", ctx.ui.theme.bold("SESSION RESOURCES")),
    divider(ctx.ui.theme, "heavy"),
    legend(ctx.ui.theme),
    "",
    ...contextSection(
      ctx.ui.theme,
      promptOptions.contextFiles ?? [],
      lastTurnFiles,
    ),
    "",
    ...subagentsSection(ctx.ui.theme, runtime),
    "",
    ...toolsSection(pi, ctx.ui.theme, tools, activeAgent),
    "",
    ...skillsSection(ctx, skills, activeAgent),
    "",
    ...commandsSection(ctx.ui.theme, commands),
    "",
    ...extensionsSection(ctx.ui.theme, tools, commands),
  ].join("\n");
}

function skillsSection(
  ctx: ExtensionCommandContext,
  skills: readonly Skill[],
  activeAgent: Agent | undefined,
): string[] {
  const selected = new Set(
    activeAgent
      ? resolveSkills({
          selectors: activeAgent.settings.skills,
          availableSkills: skills,
          cwd: ctx.cwd,
        }).map((skill) => skill.filePath)
      : skills.map((skill) => skill.filePath),
  );
  const lines = sectionHeading(
    ctx.ui.theme,
    SECTION_ICONS.skills,
    "Skills",
    `${skills.length} loaded`,
  );
  const groups = Map.groupBy(skills, skillGroupKey);

  appendGroups(lines, groups, ctx.ui.theme, skillGroupLabel, (skill) => {
    const excluded = !selected.has(skill.filePath);
    return `${skillStatus(ctx.ui.theme, skill.disableModelInvocation, excluded)} ${skill.name}`;
  });

  return withEmpty(lines, skills.length, ctx.ui.theme);
}

function toolsSection(
  pi: ExtensionAPI,
  theme: Theme,
  tools: readonly ToolInfo[],
  activeAgent: Agent | undefined,
): string[] {
  const active = new Set(pi.getActiveTools());
  const excluded = activeAgent?.settings.tools?.exclude ?? [];
  const activeCount = tools.filter((tool) => active.has(tool.name)).length;
  const width = reportWidth();
  const lines = sectionHeading(
    theme,
    SECTION_ICONS.tools,
    "Tools",
    `${tools.length} registered · ${activeCount} active · ${tools.length - activeCount} inactive`,
  );
  const entryPointState = (name: string) => {
    const entryPoint = tools.find((tool) => tool.name === name);
    if (!entryPoint || entryPoint.exposure === "hidden")
      return theme.fg("muted", "unavailable");
    return active.has(name)
      ? theme.fg("success", "active")
      : theme.fg("muted", "inactive");
  };
  lines.push(
    ...wrapTextWithAnsi(
      `Code mode: ${entryPointState("codemode")} · Tool search: ${entryPointState("tool_search")}`,
      width,
    ),
    "",
  );
  if (tools.length === 0) return withEmpty(lines, 0, theme);

  lines.push(...toolTable(theme, tools, active, excluded, width), "");
  for (const note of [
    "Active   In Pi's active set, not necessarily visible to the model.",
    "Scripts  Eligible for code-mode calls, subject to permissions.",
    "⊘        Matches an Agency exclude selector, not an execution block.",
    "Tools removed by Pi's execution filters are absent from this inventory.",
  ]) {
    lines.push(...wrapTextWithAnsi(theme.fg("muted", note), width));
  }
  return lines;
}

function toolTable(
  theme: Theme,
  tools: readonly ToolInfo[],
  active: ReadonlySet<string>,
  excluded: readonly string[],
  width: number,
): string[] {
  const headings = ["Tool", "Active", "Exposure", "Scripts"];
  const stacked = width < 48;
  const bordered = width >= 6;
  const fullWidth = [bordered ? width - 4 : width];
  // Four columns need 13 cells for borders/padding and 23 for status fields.
  const columns = stacked ? fullWidth : [width - 36, 6, 10, 7];
  const border = (
    left: string,
    join: string,
    right: string,
    widths: readonly number[],
  ) =>
    theme.fg(
      "borderMuted",
      left + widths.map((size) => "─".repeat(size + 2)).join(join) + right,
    );
  const lines: string[] = [];
  let spanning = stacked;

  const row = (cells: readonly string[], widths: readonly number[]) => {
    const wrapped = cells.map((cell, index) =>
      wrapTextWithAnsi(cell, widths[index]!),
    );
    const height = Math.max(...wrapped.map((cell) => cell.length));
    const edge = theme.fg("borderMuted", "│");
    for (let index = 0; index < height; index++) {
      const padded = wrapped.map((cell, column) => {
        const text = cell[index] ?? "";
        return ` ${text}${" ".repeat(Math.max(0, widths[column]! - visibleWidth(text)))} `;
      });
      lines.push(
        bordered ? edge + padded.join(edge) + edge : wrapped[0]![index]!,
      );
    }
  };
  const header = (text: string) => {
    if (bordered && lines.length > 1) {
      lines.push(
        border("├", spanning ? "─" : "┴", "┤", spanning ? fullWidth : columns),
      );
    }
    row([text], fullWidth);
    spanning = true;
  };

  if (bordered) lines.push(border("┌", "┬", "┐", columns));
  if (!stacked)
    row(
      headings.map((text) => theme.fg("text", theme.bold(text))),
      columns,
    );

  const sources = [...Map.groupBy(tools, extensionGroupKey).values()].toSorted(
    (a, b) => compareText(extensionGroupLabel(a), extensionGroupLabel(b)),
  );
  for (const sourceTools of sources) {
    header(theme.fg("accent", theme.bold(extensionGroupLabel(sourceTools))));
    const namespaces = [
      ...Map.groupBy(sourceTools, (tool) => tool.namespace?.name ?? ""),
    ].toSorted(([a], [b]) => compareText(a, b));
    for (const [namespace, namespaceTools] of namespaces) {
      if (namespace)
        header(theme.fg("text", theme.bold(`  Namespace: ${namespace}`)));
      for (const tool of namespaceTools) {
        if (bordered && (spanning || stacked)) {
          lines.push(border("├", "┬", "┤", columns));
        }
        spanning = false;
        const isActive = active.has(tool.name);
        const scripts =
          tool.name !== "codemode" &&
          (tool.exposure === "codemode" ||
            tool.exposure === "deferred" ||
            (tool.exposure === "direct" && isActive));
        const isExcluded = excluded.some((selector) =>
          picomatch.isMatch(tool.name, selector),
        );
        const name =
          theme.fg("text", tool.name) +
          (isExcluded ? ` ${excludedMark(theme)}` : "");
        const yesNo = (value: boolean) =>
          theme.fg(value ? "success" : "muted", value ? "yes" : "no");
        const cells = [
          name,
          yesNo(isActive),
          theme.fg("text", tool.exposure),
          yesNo(scripts),
        ];
        row(
          stacked
            ? [
                [
                  name,
                  ...cells
                    .slice(1)
                    .map((cell, index) => `${headings[index + 1]}: ${cell}`),
                ].join("\n"),
              ]
            : cells,
          columns,
        );
      }
    }
  }
  if (bordered) lines.push(border("└", "┴", "┘", columns));
  return lines;
}

function subagentsSection(
  theme: Theme,
  runtime: AgentRuntime | undefined,
): string[] {
  const enabled = (runtime?.agents ?? []).filter(isSubagent);
  const disabled = (runtime?.disabledAgents ?? []).filter(isSubagent);
  const lines = sectionHeading(
    theme,
    SECTION_ICONS.subagents,
    "Subagents",
    `${enabled.length} enabled · ${disabled.length} disabled`,
  );
  let hasPreviousGroup = false;

  for (const scope of ["project", "global"] as const) {
    const scoped = [
      ...enabled
        .filter((agent) => agent.scope === scope)
        .map((agent) => ({agent, mark: enabledMark(theme)})),
      ...disabled
        .filter((agent) => agent.scope === scope)
        .map((agent) => ({agent, mark: disabledMark(theme)})),
    ].toSorted((a, b) => compareText(a.agent.id, b.agent.id));
    if (scoped.length === 0) continue;

    if (hasPreviousGroup) lines.push("");
    hasPreviousGroup = true;
    lines.push(theme.fg("muted", `  ${scope}`));
    for (const {agent, mark} of scoped) {
      lines.push(`    ${mark} ${agent.id}`);
    }
  }

  return withEmpty(lines, enabled.length + disabled.length, theme);
}

function extensionsSection(
  theme: Theme,
  tools: readonly ToolInfo[],
  commands: readonly SlashCommand[],
): string[] {
  const sources = new Map<string, SourceInfo>();
  const addSource = (sourceInfo: SourceInfo) => {
    if (sourceInfo.source === "builtin") return;
    sources.set(provenanceKey(sourceInfo), sourceInfo);
  };

  for (const tool of tools) addSource(tool.sourceInfo);
  for (const command of commands) addSource(command.sourceInfo);

  const extensions = [...sources.values()].toSorted(compareSourceInfo);
  const lines = sectionHeading(
    theme,
    SECTION_ICONS.extensions,
    "Extensions (partial)",
  );
  lines.push(
    theme.fg(
      "muted",
      "Identified through registered tools and extension commands.",
    ),
    theme.fg("muted", "Extensions without either are omitted."),
  );

  if (extensions.length > 0) lines.push("");
  for (const extension of extensions) {
    lines.push(shortPath(extension.path));
  }

  return withEmpty(lines, extensions.length, theme);
}

function contextSection(
  theme: Theme,
  baseFiles: readonly {path: string}[],
  lastTurnFiles: ContextFileObserver["lastTurn"],
): string[] {
  const files: readonly {path: string; inPrompt?: boolean}[] =
    lastTurnFiles ?? baseFiles;
  const missing = files.filter((file) => file.inPrompt === false).length;
  const lines = sectionHeading(
    theme,
    SECTION_ICONS.context,
    "Context files",
    `${files.length} loaded${missing > 0 ? ` · ${missing} not in prompt` : ""}`,
  );
  const note = lastTurnFiles
    ? "As of the last turn."
    : "Found by Pi. Extensions can add more when a turn starts.";
  lines.push(...wrapTextWithAnsi(theme.fg("muted", note), reportWidth()), "");
  for (const file of files.toSorted((a, b) => compareText(a.path, b.path))) {
    const mark =
      file.inPrompt === false ? ` ${theme.fg("warning", "not in prompt")}` : "";
    lines.push(`  ${shortPath(file.path)}${mark}`);
  }
  return withEmpty(lines, files.length, theme);
}

function commandsSection(
  theme: Theme,
  commands: readonly SlashCommand[],
): string[] {
  const lines = sectionHeading(
    theme,
    SECTION_ICONS.commands,
    "Slash commands",
    `${commands.length} extension-provided`,
  );
  const groups = Map.groupBy(commands, extensionGroupKey);

  appendGroups(lines, groups, theme, extensionGroupLabel, (command) => {
    const description = command.description
      ? ` — ${command.description.replaceAll(/\s+/gu, " ").trim()}`
      : "";
    return `/${command.name}${description}`;
  });

  return withEmpty(lines, commands.length, theme);
}

function appendGroups<T>(
  lines: string[],
  groups: ReadonlyMap<string, readonly T[]>,
  theme: Theme,
  labelFor: (items: readonly T[]) => string,
  rowFor: (item: T) => string,
): void {
  const sortedGroups = [...groups.values()].toSorted((a, b) =>
    compareText(labelFor(a), labelFor(b)),
  );

  for (const [index, items] of sortedGroups.entries()) {
    if (index > 0) lines.push("");
    lines.push(theme.fg("muted", `  ${labelFor(items)}`));
    for (const item of items) lines.push(`    ${rowFor(item)}`);
  }
}

function sectionHeading(
  theme: Theme,
  icon: string,
  label: string,
  count?: string,
): string[] {
  const heading = `${icon}  ${label}`;
  const width = reportWidth();
  const gap = count ? width - visibleWidth(heading) - visibleWidth(count) : -1;
  const headingLine =
    count && gap >= 2
      ? `${theme.fg("success", theme.bold(heading))}${" ".repeat(gap)}${theme.fg("muted", count)}`
      : theme.fg("success", theme.bold(heading));
  const lines = [headingLine];
  if (count && gap < 2) lines.push(theme.fg("muted", count));
  lines.push(divider(theme, "light"));
  return lines;
}

function legend(theme: Theme): string {
  return [
    enabledMark(theme),
    "active/enabled",
    disabledMark(theme),
    "inactive/manual-only",
    excludedMark(theme),
    "selection-excluded",
  ].join(" ");
}

function skillStatus(
  theme: Theme,
  manualOnly: boolean,
  excluded: boolean,
): string {
  if (manualOnly) {
    const mark = disabledMark(theme);
    return excluded ? `${mark} ${excludedMark(theme)}` : mark;
  }
  return excluded ? excludedMark(theme) : enabledMark(theme);
}

function enabledMark(theme: Theme): string {
  return theme.fg("success", "●");
}

function disabledMark(theme: Theme): string {
  return theme.fg("muted", "○");
}

function excludedMark(theme: Theme): string {
  return theme.fg("warning", "⊘");
}

function withEmpty(lines: string[], count: number, theme: Theme): string[] {
  if (count === 0) lines.push(theme.fg("muted", "(none)"));
  return lines;
}

function skillGroupKey(skill: Skill): string {
  const {sourceInfo} = skill;
  if (sourceInfo.origin === "package") return `package:${sourceInfo.source}`;
  return `directory:${skillDirectory(skill)}`;
}

function skillGroupLabel(skills: readonly Skill[]): string {
  const skill = skills[0]!;
  const {sourceInfo} = skill;
  if (sourceInfo.origin === "package") return packageSourceLabel(sourceInfo);
  return shortPath(skillDirectory(skill));
}

function skillDirectory(skill: Skill): string {
  return path.dirname(path.dirname(skill.sourceInfo.path));
}

function packageSourceLabel(sourceInfo: SourceInfo): string {
  if (sourceInfo.source.startsWith("npm:")) {
    return sourceInfo.source.slice("npm:".length);
  }
  if (sourceInfo.source.startsWith("git:")) {
    return sourceInfo.source.slice("git:".length);
  }
  return sourceInfo.source;
}

function extensionGroupKey(resource: SourcedResource): string {
  return resource.sourceInfo.source === "builtin"
    ? "builtin"
    : provenanceKey(resource.sourceInfo);
}

function extensionGroupLabel(resources: readonly SourcedResource[]): string {
  const sourceInfo = resources[0]!.sourceInfo;
  return sourceInfo.source === "builtin"
    ? "Built-in"
    : shortPath(sourceInfo.path);
}

function provenanceKey(sourceInfo: SourceInfo): string {
  return [
    sourceInfo.source,
    sourceInfo.scope,
    sourceInfo.origin,
    sourceInfo.path,
  ].join("\0");
}

function shortPath(filePath: string): string {
  const home = homedir();
  if (filePath === home) return "~";
  if (filePath.startsWith(`${home}${path.sep}`)) {
    return `~${filePath.slice(home.length)}`;
  }
  return filePath;
}

function isSubagent(agent: Agent): boolean {
  return agent.settings.mode !== "primary";
}

function compareByName(a: {name: string}, b: {name: string}): number {
  return compareText(a.name, b.name);
}

function compareCommands(a: SlashCommand, b: SlashCommand): number {
  return (
    compareText(extensionGroupLabel([a]), extensionGroupLabel([b])) ||
    compareText(a.name, b.name)
  );
}

function compareSourceInfo(a: SourceInfo, b: SourceInfo): number {
  return compareText(a.path, b.path) || compareText(a.source, b.source);
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function divider(theme: Theme, weight: "heavy" | "light"): string {
  const character = weight === "heavy" ? "━" : "─";
  return theme.fg("muted", character.repeat(reportWidth()));
}

function reportWidth(): number {
  const terminalWidth = process.stdout.columns || 80;
  return Math.max(1, Math.min(100, terminalWidth - 4));
}
