import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  getMarkdownTheme,
  keyHint,
  type MessageRenderer,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  type AutocompleteItem,
  Box,
  Markdown,
  Spacer,
  Text,
} from "@earendil-works/pi-tui";
import {agentLabel} from "../../labels.js";
import {buildOrderedSystemPrompt} from "../../prompt/layout.js";
import {
  type CapturedRequest,
  getRequestCapture,
} from "../inspection/request-capture.js";
import type {ResolutionWarning} from "../resolution.js";
import type {AgentRuntime} from "../runtime.js";
import {
  SYSTEM_PROMPT_COMMAND_NAME,
  SYSTEM_PROMPT_CURRENT_COMMAND_NAME,
  SYSTEM_PROMPT_LAST_COMMAND_NAME,
} from "./names.js";
import {selectAgencyAgent} from "./select.js";

const PREVIEW_MESSAGE_TYPE = "agency-system-prompt-preview";

type RuntimeGetter = () => AgentRuntime | undefined;

/**
 * `markdown` renders the prompt through the TUI Markdown component, which
 * normalizes whitespace (blank-line runs collapse to one, and HTML-ish blocks
 * lose their trailing blank line). `raw` shows the exact text.
 */
type PreviewFormat = "markdown" | "raw";

type PreviewMsg = {
  label: string;
  prompt: string;
  format: PreviewFormat;
  /** Always-visible content rendered under the header line. */
  subheader?: string;
};
type PreviewMsgDetails = PreviewMsg & {kind: "prompt"};
type PreviewMsgSummary = {charCount: string; lineCount: string};

export function registerSystemPromptCommands(
  pi: ExtensionAPI,
  getRuntime: RuntimeGetter,
) {
  const capture = getRequestCapture(pi);

  pi.registerMessageRenderer(PREVIEW_MESSAGE_TYPE, renderPreviewMessage);

  pi.registerCommand(SYSTEM_PROMPT_LAST_COMMAND_NAME, {
    description: "Show the last captured system prompt",
    getArgumentCompletions: formatAutocompleteEntries,
    handler: async (args, ctx) => {
      const format = parsePreviewFormat(args, ctx);
      if (!format) return;
      sendCapturedPrompt(
        pi,
        ctx,
        capture.latest,
        format,
        "Last Captured System Prompt",
      );
    },
  });

  pi.registerCommand(SYSTEM_PROMPT_CURRENT_COMMAND_NAME, {
    description: "Capture the current system prompt through a confirmed turn",
    getArgumentCompletions: formatAutocompleteEntries,
    handler: async (args, ctx) => {
      const format = parsePreviewFormat(args, ctx);
      if (!format) return;

      const runtime = getRuntime();
      if (!runtime) {
        ctx.ui.notify("Agency agents are not loaded", "warning");
        return;
      }

      const activeAgent = runtime.getActiveAgent();
      const label = activeAgent
        ? `Captured system prompt: ${agentLabel(activeAgent)}`
        : "Captured system prompt: Default Pi";

      const captured = await capture.refresh(ctx);
      if (!captured) return;

      sendCapturedPrompt(pi, ctx, captured, format, label);
    },
  });

  pi.registerCommand(SYSTEM_PROMPT_COMMAND_NAME, {
    description: "Preview the system prompt for an agent",
    getArgumentCompletions: (prefix) => [
      // ...formatAutocompleteEntries(),
      ...agentAutocompleteEntries(getRuntime(), prefix),
    ],
    handler: async (args, ctx) => {
      const parsed = parsePreviewArgs(args, ctx);
      if (!parsed) return;
      const {format, agentId} = parsed;

      const runtime = getRuntime();
      if (!runtime) {
        ctx.ui.notify("Agency is not loaded", "warning");
        return;
      }

      if (runtime.agents.length === 0) {
        ctx.ui.notify("No agents found", "warning");
        return;
      }

      const agent = agentId
        ? runtime.agents.find((a) => a.id === agentId)
        : await selectAgencyAgent(ctx, runtime.agents);

      if (!agent) {
        if (agentId) {
          ctx.ui.notify(`Unknown agent "${agentId}"`, "warning");
        }
        return;
      }

      const preview = await runtime.renderAgentSystemPrompt({
        ctx,
        agent,
        systemPromptOptions: ctx.getSystemPromptOptions(),
      });

      const notice = ctx.ui.theme.fg(
        "dim",
        `Local preview from Pi's base options. Changes from other extensions, including added context files, are not shown. Use /${SYSTEM_PROMPT_LAST_COMMAND_NAME} or /${SYSTEM_PROMPT_CURRENT_COMMAND_NAME} to see the captured prompt.`,
      );

      const warnings = formatWarningsSubheader(preview.warnings);

      sendPreviewMsg(pi, {
        format,
        label: agentLabel(agent),
        prompt: await buildOrderedSystemPrompt(
          ctx,
          preview.systemPromptOptions,
          preview.sectionOrder,
        ),
        subheader: warnings ? `${notice}\n${warnings}` : notice,
      });
    },
  });
}

// ── Preview Messages ─────────

function sendCapturedPrompt(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  captured: CapturedRequest | undefined,
  format: PreviewFormat,
  label: string,
) {
  if (!captured) {
    ctx.ui.notify("No previous system prompt available", "warning");
    return;
  }

  if (!captured.ok) {
    ctx.ui.notify(
      `System prompt capture failed (${captured.api}):\n${captured.error}`,
      "warning",
    );
    return;
  }

  sendPreviewMsg(pi, {format, label, prompt: captured.request.prompt});
}

type PreviewArgs = {format: PreviewFormat; agentId?: string};

function sendPreviewMsg(pi: ExtensionAPI, msg: PreviewMsg) {
  pi.sendMessage({
    customType: PREVIEW_MESSAGE_TYPE,
    content: [],
    display: true,
    details: {kind: "prompt", ...msg},
  });
}

// ── Arguments ─────────

/**
 * Parses the agent preview command arguments: order-free tokens where
 * `markdown`/`raw` select the format and any other single token names an agent
 * by id. Notifies and returns null when more than one non-format token is
 * given.
 */
function parsePreviewArgs(
  args: string,
  ctx: ExtensionCommandContext,
): PreviewArgs | null {
  let format: PreviewFormat = "markdown";
  let agentId: string | undefined;

  for (const token of args.trim().split(/\s+/u).filter(Boolean)) {
    if (token === "markdown" || token === "raw") {
      format = token;
      continue;
    }

    if (agentId) {
      ctx.ui.notify(
        `Too many arguments — expected at most one agent id and one format ("markdown" or "raw")`,
        "warning",
      );
      return null;
    }

    agentId = token;
  }

  return {format, agentId};
}

/**
 * Parses the preview command argument into a format. Notifies and returns null
 * on unknown arguments so callers bail before doing any work (the
 * current-prompt command would otherwise run a bootstrap turn on a typo).
 */
function parsePreviewFormat(
  args: string,
  ctx: ExtensionCommandContext,
): PreviewFormat | null {
  const arg = args.trim();
  if (arg === "") return "markdown";
  if (arg === "markdown") return "markdown";
  if (arg === "raw") return "raw";

  ctx.ui.notify(
    `Unknown argument "${arg}" — pass "raw" for a whitespace-exact preview`,
    "warning",
  );
  return null;
}

// ── Autocomplete ─────────

function agentAutocompleteEntries(
  runtime: AgentRuntime | undefined,
  searchPrefix: string,
): AutocompleteItem[] {
  const entries = (runtime?.agents ?? []).map((agent) => ({
    value: agent.id,
    label: agent.id,
    description:
      agent.settings.description ??
      agent.settings.name ??
      `Agent [${agent.scope}]`,
  }));

  const prefix = searchPrefix.trim();

  return prefix ? entries.filter(({value}) => value.includes(prefix)) : entries;
}

function formatAutocompleteEntries(): AutocompleteItem[] {
  return [
    {
      value: "raw",
      label: "Raw",
      description: "Show the exact text",
    },
    {
      value: "markdown",
      label: "Markdown",
      description: "Show the text as rendered by the TUI Markdown component",
    },
  ];
}

// ── Rendering ─────────

const renderPreviewMessage: MessageRenderer<PreviewMsgDetails> = (...args) => {
  const [message, options, theme] = args;
  const msg = message.details;
  const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));

  if (!msg || typeof msg !== "object") {
    box.addChild(new Text(formatLabel(theme, "Invalid preview details"), 0, 0));
    return box;
  }

  box.addChild(
    new Text(
      formatPreviewHeader(
        theme,
        msg.label,
        summarizeText(msg.prompt),
        msg.format,
        options.expanded,
      ),
      0,
      0,
    ),
  );

  if (msg.subheader) {
    box.addChild(new Text(colorLines(theme, msg.subheader), 0, 0));
  }

  if (options.expanded) {
    box.addChild(new Spacer(1));
    if (msg.format === "raw") {
      box.addChild(new Text(colorLines(theme, msg.prompt), 0, 0));
    } else {
      box.addChild(
        new Markdown(msg.prompt, 0, 0, getMarkdownTheme(), {
          color: (text) => theme.fg("customMessageText", text),
        }),
      );
    }
  }

  return box;
};

const summarizeText = (text: string): PreviewMsgSummary => {
  const lineCount = text === "" ? 0 : text.split("\n").length;
  return {
    charCount: text.length.toLocaleString(),
    lineCount: lineCount.toLocaleString(),
  };
};

const formatPreviewHeader = (
  theme: Theme,
  label: string,
  summary: PreviewMsgSummary,
  format: PreviewFormat,
  expanded: boolean,
) => {
  const formatText = format === "raw" ? [theme.fg("muted", "·"), "raw"] : [];

  return [
    formatLabel(theme, label),
    theme.fg("muted", "·"),
    `${summary.charCount} chars`,
    theme.fg("muted", "·"),
    `${summary.lineCount} lines`,
    ...formatText,
    theme.fg("muted", "·"),
    keyHint("app.tools.expand", expanded ? "to collapse" : "to expand"),
  ].join(" ");
};

const formatLabel = (theme: Theme, label: string) => {
  return [
    theme.fg("customMessageLabel", theme.bold("[agency]")),
    theme.bold(label),
  ].join(" ");
};

const formatWarningsSubheader = (
  warnings: readonly ResolutionWarning[],
): string | undefined => {
  if (warnings.length === 0) return undefined;

  const lines = warnings.map((warning) => {
    switch (warning.kind) {
      case "unmatched-tools": {
        return `Unknown tools: ${warning.selectors.join(", ")}`;
      }
      case "unavailable-model": {
        return `Unavailable model: ${warning.modelId}`;
      }
      default: {
        const _exhaustive: never = warning;
        return _exhaustive;
      }
    }
  });

  return lines.map((line) => ` ⚠ ${line}`).join("\n");
};

/**
 * Colors each line separately: a single span across newlines would lose its
 * color on continuation lines after wrapping.
 */
const colorLines = (theme: Theme, text: string): string =>
  text
    .split("\n")
    .map((line) => theme.fg("customMessageText", line))
    .join("\n");
