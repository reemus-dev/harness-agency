import {stripVTControlCharacters} from "node:util";
import {DynamicBorder, getMarkdownTheme} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Markdown,
  Spacer,
  Text,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type {SubagentToolCall, SubagentToolResult} from "./tool-result.js";
import type {SubagentToolDefinition} from "./tool.js";

const PREVIEW_WIDTH = 100;
const ERROR_PREVIEW_WIDTH = 160;
const COLLAPSED_RUNNING_TOOL_LIMIT = 5;

type RenderCall = NonNullable<SubagentToolDefinition["renderCall"]>;
type RenderResult = NonNullable<SubagentToolDefinition["renderResult"]>;
type Theme = Parameters<RenderCall>[1];
type DisplayColor = "error" | "success" | "warning";

type DisplayStyle = {
  color: DisplayColor;
  icon: string;
};

const STARTING_STYLE: DisplayStyle = {color: "warning", icon: "◌"};

const STATUS_STYLES: Record<string, DisplayStyle> = {
  completed: {color: "success", icon: "✓"},
  error: {color: "error", icon: "✗"},
  failed: {color: "error", icon: "✗"},
  invalid_request: {color: "error", icon: "✗"},
  running: {color: "warning", icon: "↻"},
  starting: STARTING_STYLE,
};

const TOOL_STYLES: Record<SubagentToolCall["state"], DisplayStyle> = {
  error: {color: "error", icon: "✗"},
  pending: {color: "warning", icon: "↻"},
  success: {color: "success", icon: "✓"},
};

function previewText(text: string, width = PREVIEW_WIDTH): string {
  const cleaned = stripVTControlCharacters(text)
    .replaceAll(/\s+/gu, " ")
    .trim();

  // Truncation adds ANSI resets that would clear the surrounding tool background.
  return stripVTControlCharacters(truncateToWidth(cleaned, width));
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text === "" ? undefined : text;
}

function getToolActivity(details: SubagentToolResult["details"] | undefined): {
  toolCalls: number;
  tools: SubagentToolCall[];
} {
  return details && "tools" in details
    ? {toolCalls: details.toolCalls, tools: details.tools}
    : {toolCalls: 0, tools: []};
}

function createHeading(options: {
  agentId?: string;
  details?: SubagentToolResult["details"];
  continuationId?: string;
  fallbackStatus: "starting" | "running";
  name?: string;
  prompt?: string;
  theme: Theme;
  toolCalls?: number;
  variant?: string;
}): string {
  const {details, fallbackStatus, theme} = options;
  const status = details?.status ?? fallbackStatus;
  const statusStyle = STATUS_STYLES[status] ?? STARTING_STYLE;
  const agentId =
    details && "agentId" in details ? details.agentId : options.agentId;
  let variant: string | undefined;
  if (details && "variant" in details) {
    variant = details.variant;
  } else if (!options.continuationId) {
    variant = options.variant;
  }
  const toolCalls =
    getToolActivity(details).toolCalls || (options.toolCalls ?? 0);

  const bullet = theme.fg("muted", "•");
  const toolTitle = theme.fg("toolTitle", theme.bold("subagent"));
  const toolIcon = theme.fg(statusStyle.color, statusStyle.icon);
  const lines = [`${toolTitle} ${toolIcon}`];

  if (agentId) {
    const identity = variant ? `${agentId} (${variant})` : agentId;
    lines.push(theme.fg("accent", previewText(identity, 40)));
  }

  const label =
    options.name && options.name !== agentId ? options.name : options.prompt;
  if (label) {
    lines.push(theme.fg("dim", previewText(label)));
  }

  const continuationId =
    options.continuationId ??
    (details && "continuationId" in details
      ? details.continuationId
      : undefined);

  const invocation =
    details && "invocation" in details ? details.invocation : undefined;

  if (continuationId) {
    lines.push(theme.fg("dim", `${continuationId} (${invocation ?? "?"})`));
  }

  lines.push(theme.fg("dim", `${toolCalls} tools`));

  return lines.join(` ${bullet} `);
}

function addMarkdown(
  container: Container,
  markdown: string | undefined,
  emptyText: string,
  theme: Theme,
): void {
  container.addChild(
    markdown
      ? new Markdown(markdown, 0, 0, getMarkdownTheme())
      : new Text(theme.fg("muted", emptyText), 0, 0),
  );
}

function addSeparator(container: Container, theme: Theme): void {
  container.addChild(new Spacer(1));
  container.addChild(new DynamicBorder((text) => theme.fg("muted", text)));
  container.addChild(new Spacer(1));
}

function addToolList(
  container: Container,
  details: SubagentToolResult["details"] | undefined,
  theme: Theme,
  limit?: number,
): void {
  const tools = getToolActivity(details).tools;
  const visibleTools = typeof limit === "number" ? tools.slice(-limit) : tools;

  if (visibleTools.length === 0) {
    container.addChild(new Text(theme.fg("muted", "No tool calls"), 0, 0));
    return;
  }

  const skipped = tools.length - visibleTools.length;
  const lines = visibleTools.map((tool) => {
    const style = TOOL_STYLES[tool.state];
    return [
      theme.fg("muted", "•"),
      theme.fg("toolTitle", tool.name),
      theme.fg(style.color, style.icon),
    ].join(" ");
  });

  if (skipped > 0) {
    lines.unshift(theme.fg("muted", `… ${skipped} earlier tool calls`));
  }

  container.addChild(new Text(lines.join("\n"), 0, 0));
}

export const renderSubagentCall: RenderCall = (args, theme, context) => {
  if (!context.isPartial || context.executionStarted) {
    return new Text("", 0, 0);
  }

  const prompt = trimmedString(args?.prompt);
  const heading = createHeading({
    agentId: trimmedString(args?.agentId),
    continuationId: trimmedString(args?.continuationId),
    fallbackStatus: "starting",
    name: trimmedString(args?.name),
    variant: trimmedString(args?.variant),
    toolCalls: 0,
    prompt,
    theme,
  });

  if (!context.expanded) {
    return new Text(heading, 0, 0);
  }

  const container = new Container();
  container.addChild(new Text(heading, 0, 0));
  container.addChild(new DynamicBorder((text) => theme.fg("muted", text)));
  addMarkdown(container, prompt, "No subagent prompt", theme);
  return container;
};

export const renderSubagentResult: RenderResult = (
  result,
  opts,
  theme,
  context,
) => {
  const output = result.content
    .filter(
      (part): part is {type: "text"; text: string} =>
        part.type === "text" && typeof part.text === "string",
    )
    .map((part) => part.text)
    .join("\n")
    .trim();
  const details = result.details;
  const prompt = trimmedString(context.args?.prompt);
  const heading = createHeading({
    agentId: trimmedString(context.args?.agentId),
    continuationId: trimmedString(context.args?.continuationId),
    fallbackStatus: opts.isPartial ? "running" : "starting",
    name: trimmedString(context.args?.name),
    variant: trimmedString(context.args?.variant),
    details,
    prompt,
    theme,
  });

  if (context.isError && !opts.expanded) {
    const message = previewText(
      output || "subagent failed",
      ERROR_PREVIEW_WIDTH,
    );
    return new Text(
      `${heading}\n${theme.fg("error", `Error: ${message}`)}`,
      0,
      0,
    );
  }

  if (!opts.expanded) {
    if (!opts.isPartial && details?.status !== "running") {
      return new Text(heading, 0, 0);
    }

    const container = new Container();
    container.addChild(new Text(heading, 0, 0));
    addToolList(container, details, theme, COLLAPSED_RUNNING_TOOL_LIMIT);
    return container;
  }

  const container = new Container();
  container.addChild(new Text(heading, 0, 0));
  container.addChild(new DynamicBorder((text) => theme.fg("muted", text)));
  addMarkdown(container, prompt, "No subagent prompt", theme);
  addSeparator(container, theme);
  addToolList(container, details, theme);

  if (!opts.isPartial && details?.status !== "running" && output) {
    addSeparator(container, theme);
    addMarkdown(container, output, "", theme);
  }

  return container;
};
