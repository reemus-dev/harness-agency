import {atom, memberOf, read, update} from "claude-code";
import type {
  EngineInterface,
  PromptComposeSection,
  Register,
} from "claude-code";

const SCRIPT = "dist/script.mjs";
const SCRIPT_TIMEOUT_MS = 10_000;
const PROMPT_COMMAND = "ag-prompt";

/** Parts a report's summary from the prompt's text in the row it prints. */
const REPORT_BREAK = "\n\n---\n\n";

const BOLD = "\u001B[1m";
const NOT_BOLD = "\u001B[22m";
const LABEL_SEPARATOR = " · ";

type GivenSection = Pick<PromptComposeSection, "id" | "scope">;

/** A section of the arranged prompt. One without `text` is a composed one. */
type ArrangedSection = GivenSection & {text?: string};

/** A given section with the length of its text. */
type SizedSection = GivenSection & {size: number};

/** One request to the script, which `src/script.ts` validates. */
type ScriptRequest =
  | {command: "render"; cwd: string; model: string; sections: GivenSection[]}
  | {
      command: "report";
      cwd: string;
      model: string;
      transcriptPath: string;
      given: SizedSection[];
      fresh: readonly PromptComposeSection[];
    };

/** `agent` is null when Agency has no default agent on Claude Code. */
type RenderResponse =
  | {agent: null}
  | {agent: {id: string; name: string | null}; sections: ArrangedSection[]};

const agentLabel = atom({plugin: "agency", key: "agentLabel"} as const, null);
const isReportOpen = atom(
  {plugin: "agency", key: "isReportOpen"} as const,
  true,
);
const isPromptOpen = atom(
  {plugin: "agency", key: "isPromptOpen"} as const,
  false,
);

export const register: Register = (on) => {
  /** The sections Claude Code last composed, before Agency arranged them. */
  let lastGiven: SizedSection[] | undefined;
  /** Whether a prompt composed to be sent has set the label. */
  let hasSentLabel = false;

  on("session.start", async ($, e, next) => {
    const started = await next(e);

    await $.command.register({
      name: PROMPT_COMMAND,
      description:
        "Compare the system prompt this session sent with a fresh render",
    });
    // The label shows which agent a first prompt would get, and a broken
    // agent shows its reason while an edit can still reach this session.
    void (async () => {
      try {
        const {agent} = await renderPrompt($, await $.session.model(), []);
        // A prompt composed meanwhile has set the label for what it sent.
        await update($, agentLabel, (shown) =>
          hasSentLabel ? shown : labelOf(agent),
        );
      } catch (error) {
        noticeUnchanged($, error);
      }
    })();

    return started;
  });

  on("prompt.compose", async ($, e, next) => {
    // The agent's prompt is for the main agent, not for a teammate it spawns.
    if (e.traits.includes("teammate")) return next(e);

    // The label names the agent of the prompt Claude Code sends. A preview,
    // such as the one `/ag-prompt` or `/context` asks for, sends nothing.
    const showAgent = async (agent: RenderResponse["agent"]) => {
      const isPreview =
        next.origin.plugin !== "engine" || e.traits.includes("analysis");
      if (isPreview) return;

      hasSentLabel = true;
      await update($, agentLabel, () => labelOf(agent));
    };

    const composed = await next(e);
    lastGiven = composed.sections.map(({id, scope, text}) => ({
      id,
      scope,
      size: text.length,
    }));

    try {
      const response = await renderPrompt(
        $,
        e.model,
        lastGiven.map(({id, scope}) => ({id, scope})),
      );

      const arranged =
        response.agent === null
          ? composed
          : {sections: fillSections(response.sections, composed.sections)};
      await showAgent(response.agent);

      return arranged;
    } catch (error) {
      noticeUnchanged($, error);
      await showAgent(null);
      return composed;
    }
  });

  on("ui.render", {component: "StatusLine"}, async ($, e, next) => {
    const label = await read($, agentLabel);
    if (label === null) return next(e);

    const {text} = e.props;
    return next({
      ...e,
      props: {
        ...e.props,
        text: text === null ? bold(label) : labelled(text, label),
      },
    });
  });

  on("command.run", {command: PROMPT_COMMAND}, async ($) => {
    try {
      const previous = lastGiven;
      const fresh = await $.prompt.compose();
      if (!lastGiven || lastGiven === previous) {
        throw new Error("Claude Code composed a prompt without Agency");
      }

      const {transcriptPath} = await $.session.info();
      const report = await runScript($, {
        command: "report",
        cwd: await $.session.root(),
        model: await $.session.model(),
        transcriptPath,
        given: lastGiven,
        fresh: fresh.sections,
      });
      if (!isReport(report)) {
        throw new TypeError("the script printed an unexpected shape");
      }

      return {
        text: `${report.summary}${REPORT_BREAK}${report.prompt}`,
        isTextDisplayOnly: true,
      };
    } catch (error) {
      return {
        text: `Agency could not report the system prompt: ${reasonOf(error)}`,
        isTextDisplayOnly: true,
      };
    }
  });

  on(
    "ui.render",
    {component: "CommandOutput", props: {command: PROMPT_COMMAND}},
    async ($, e, next) => {
      const breakAt = e.props.text.indexOf(REPORT_BREAK);
      // The terminal reports a click in its fullscreen layout alone. Without
      // one, nothing could open the prompt's text, so the row stays whole.
      const takesClicks =
        e.surface !== "terminal" || e.viewport?.isFullscreen === true;
      if (breakAt === -1 || !takesClicks) return next(e);

      const {Box, Button, Markdown} = $.ui.resolve(e);
      const showsReport = await read($, memberOf(isReportOpen, e));
      const showsPrompt = await read($, memberOf(isPromptOpen, e));
      const rows = [
        Button({
          key: `report:${e.requestId}`,
          plain: true,
          label: `${mark(showsReport)} System prompt`,
          onPress: () => update($, memberOf(isReportOpen, e), (open) => !open),
        }),
      ];
      if (showsReport) {
        rows.push(
          Markdown({text: e.props.text.slice(0, breakAt)}),
          Button({
            key: `prompt:${e.requestId}`,
            plain: true,
            label: `${mark(showsPrompt)} Prompt text`,
            onPress: () =>
              update($, memberOf(isPromptOpen, e), (open) => !open),
          }),
        );
      }
      if (showsReport && showsPrompt) {
        rows.push(
          Markdown({text: e.props.text.slice(breakAt + REPORT_BREAK.length)}),
          // Opening the text leaves the view at its end, far below the first.
          Button({
            key: `prompt-end:${e.requestId}`,
            plain: true,
            label: "▴ Hide prompt text",
            onPress: () =>
              update($, memberOf(isPromptOpen, e), (open) => !open),
          }),
        );
      }

      return Box({flexDirection: "column", gap: 1, children: rows});
    },
  );
};

/** Has the script render the default agent and arrange these sections. */
async function renderPrompt(
  $: EngineInterface,
  model: string,
  sections: GivenSection[],
): Promise<RenderResponse> {
  const response = await runScript($, {
    command: "render",
    cwd: await $.session.root(),
    model,
    sections,
  });
  if (!isRenderResponse(response)) {
    throw new TypeError("the script printed an unexpected shape");
  }

  return response;
}

function labelOf(agent: RenderResponse["agent"]) {
  return agent === null ? null : (agent.name ?? agent.id);
}

/**
 * Runs the bundled Node script with one request. The script rejects by exiting
 * non-zero.
 */
async function runScript(
  $: EngineInterface,
  request: ScriptRequest,
): Promise<unknown> {
  const {exitCode, stdout, stderr} = await $.process.run(
    ["node", `${$.plugin.root}/${SCRIPT}`],
    {stdin: JSON.stringify(request), timeoutMs: SCRIPT_TIMEOUT_MS},
  );
  if (exitCode !== 0) {
    throw new Error(stderr.trim() || `the script exited ${exitCode}`);
  }

  return JSON.parse(stdout);
}

/** Gives each arranged section without text the text Claude Code composed. */
function fillSections(
  arranged: readonly ArrangedSection[],
  composed: readonly PromptComposeSection[],
): PromptComposeSection[] {
  const composedText = new Map(composed.map(({id, text}) => [id, text]));
  const seen = new Set<string>();

  return arranged.map(({id, scope, text}) => {
    if (seen.has(id)) {
      throw new Error(`the arranged prompt repeats the section "${id}"`);
    }
    seen.add(id);

    const filled = text ?? composedText.get(id);
    if (filled === undefined) {
      throw new Error(`the arranged prompt names an unknown section "${id}"`);
    }
    return {id, scope, text: filled};
  });
}

/**
 * Opens the status line's first row with the label. A status command that
 * aligns text to the right edge pads the row to the terminal's width, so the
 * label takes its columns from the row's widest gap.
 */
function labelled(text: string, label: string) {
  const [first = "", ...rest] = text.split("\n");
  const width = label.length + LABEL_SEPARATOR.length;

  const gaps = first.match(/[ \u00A0]{2,}/gu) ?? [];
  const widest = gaps.reduce((a, b) => (b.length > a.length ? b : a), "");
  const fitted = first.replace(
    widest,
    widest.slice(Math.min(width, widest.length - 1)),
  );

  return [`${bold(label)}${LABEL_SEPARATOR}${fitted}`, ...rest].join("\n");
}

function bold(text: string) {
  return `${BOLD}${text}${NOT_BOLD}`;
}

function mark(isOpen: boolean) {
  return isOpen ? "▾" : "▸";
}

function noticeUnchanged($: EngineInterface, error: unknown) {
  $.ui.toast(`Agency left the system prompt unchanged: ${reasonOf(error)}`);
}

function reasonOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isRenderResponse(value: unknown): value is RenderResponse {
  if (typeof value !== "object" || value === null || !("agent" in value)) {
    return false;
  }
  if (value.agent === null) return true;

  const {agent} = value;
  return (
    typeof agent === "object" &&
    "id" in agent &&
    typeof agent.id === "string" &&
    "name" in agent &&
    (agent.name === null || typeof agent.name === "string") &&
    "sections" in value &&
    Array.isArray(value.sections) &&
    value.sections.every(isArrangedSection)
  );
}

function isArrangedSection(value: unknown): value is ArrangedSection {
  if (typeof value !== "object" || value === null) return false;
  if (!("id" in value) || typeof value.id !== "string") return false;
  if (!("scope" in value)) return false;
  if (value.scope !== "shared" && value.scope !== "session") return false;

  return !("text" in value) || typeof value.text === "string";
}

function isReport(value: unknown): value is {summary: string; prompt: string} {
  return (
    typeof value === "object" &&
    value !== null &&
    "summary" in value &&
    typeof value.summary === "string" &&
    "prompt" in value &&
    typeof value.prompt === "string"
  );
}
