import {atom, read, update} from "claude-code";
import type {
  EngineInterface,
  PromptComposeSection,
  Register,
} from "claude-code";

const SCRIPT = "dist/script.mjs";
const SCRIPT_TIMEOUT_MS = 10_000;
const PROMPT_COMMAND = "ag-prompt";

const BOLD = "\u001B[1m";
const NOT_BOLD = "\u001B[22m";

type GivenSection = Pick<PromptComposeSection, "id" | "scope">;

type RenderRequest = {
  command: "render";
  cwd: string;
  model: string;
  sections: GivenSection[];
};

/** A section of the arranged prompt. One without `text` is a composed one. */
type ArrangedSection = GivenSection & {text?: string};

/**
 * `agent` is null when Agency has no default agent on Claude Code. The answer
 * holds more than the hooks read, and a report request hands it back whole.
 */
type RenderResponse =
  | {agent: null}
  | {agent: {id: string; name: string | null}; sections: ArrangedSection[]};

type ReportRequest = {
  command: "report";
  sessionId: string;
  transcriptPath: string;
  given: (GivenSection & {size: number})[];
  outcome: RenderResponse | {error: string};
  fresh: readonly PromptComposeSection[];
};

/** What the last composition gave Agency and what Agency made of it. */
type Composition = Pick<ReportRequest, "given" | "outcome">;

const agentLabel = atom({plugin: "agency", key: "agentLabel"} as const, null);

export const register: Register = (on) => {
  let lastComposition: Composition | undefined;

  on("session.start", async ($, e, next) => {
    const started = await next(e);

    await $.command.register({
      name: PROMPT_COMMAND,
      description:
        "Compare the system prompt this session sent with a fresh render",
    });
    // The label shows which agent a first prompt would get, and a broken
    // agent shows its reason while an edit can still reach this session.
    void renderPrompt($, {model: await $.session.model(), sections: []}).catch(
      (error: unknown) => noticeUnchanged($, error),
    );

    return started;
  });

  on("prompt.compose", async ($, e, next) => {
    // The agent's prompt is for the main agent, not for a teammate it spawns.
    if (e.traits.includes("teammate")) return next(e);

    const composed = await next(e);
    const given = composed.sections.map(({id, scope, text}) => ({
      id,
      scope,
      size: text.length,
    }));

    try {
      const outcome = await renderPrompt($, {
        model: e.model,
        sections: given.map(({id, scope}) => ({id, scope})),
      });
      const sections =
        outcome.agent === null
          ? composed.sections
          : fillSections(outcome.sections, composed.sections);

      lastComposition = {given, outcome};
      return {sections};
    } catch (error) {
      lastComposition = {given, outcome: {error: reasonOf(error)}};
      noticeUnchanged($, error);
      return composed;
    }
  });

  on("ui.render", {component: "StatusLine"}, async ($, e, next) => {
    const label = await read($, agentLabel);
    if (label === null) return next(e);

    const {text} = e.props;
    const shown = `${BOLD}${label}${NOT_BOLD}`;
    return next({
      ...e,
      props: {...e.props, text: text === null ? shown : `${shown} · ${text}`},
    });
  });

  on("command.run", {command: PROMPT_COMMAND}, async ($) => {
    try {
      const previous = lastComposition;
      const fresh = await $.prompt.compose();
      if (!lastComposition || lastComposition === previous) {
        throw new Error("Claude Code composed a prompt without Agency");
      }

      const {transcriptPath} = await $.session.info();
      const report = await runScript($, {
        command: "report",
        sessionId: await $.session.id(),
        transcriptPath,
        ...lastComposition,
        fresh: fresh.sections,
      });
      if (!hasText(report)) {
        throw new TypeError("the script printed an unexpected shape");
      }

      return {text: report.text, isTextDisplayOnly: true};
    } catch (error) {
      return {
        text: `Agency could not report the system prompt: ${reasonOf(error)}`,
        isTextDisplayOnly: true,
      };
    }
  });
};

/** Renders the default agent, and shows it as the session's agent. */
async function renderPrompt(
  $: EngineInterface,
  request: Pick<RenderRequest, "model" | "sections">,
): Promise<RenderResponse> {
  const response = await runScript($, {
    command: "render",
    cwd: await $.session.root(),
    ...request,
  });
  if (!isRenderResponse(response)) {
    throw new TypeError("the script printed an unexpected shape");
  }

  const label =
    response.agent === null ? null : (response.agent.name ?? response.agent.id);
  await update($, agentLabel, () => label);

  return response;
}

/** Runs the bundled Node script, which rejects by exiting non-zero. */
async function runScript(
  $: EngineInterface,
  request: RenderRequest | ReportRequest,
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

  return (
    typeof value.agent === "object" &&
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

function hasText(value: unknown): value is {text: string} {
  return (
    typeof value === "object" &&
    value !== null &&
    "text" in value &&
    typeof value.text === "string"
  );
}
