import type {
  EngineInterface,
  PromptComposeSection,
  Register,
} from "claude-code";

const RENDER_SCRIPT = "dist/render.mjs";
const RENDER_TIMEOUT_MS = 10_000;

type RenderRequest = {
  cwd: string;
  model: string;
  sections: Pick<PromptComposeSection, "id" | "scope">[];
};

/** A section of the arranged prompt. One without `text` is a composed one. */
type ArrangedSection = Pick<PromptComposeSection, "id" | "scope"> & {
  text?: string;
};

/** `agent` is null when Agency has no default agent on Claude Code. */
type RenderResponse =
  | {agent: null}
  | {agent: {id: string; name: string | null}; sections: ArrangedSection[]};

export const register: Register = (on) => {
  on("prompt.compose", async ($, e, next) => {
    // The agent's prompt is for the main agent, not for a teammate it spawns.
    if (e.traits.includes("teammate")) return next(e);

    const composed = await next(e);

    try {
      const response = await renderPrompt($, {
        cwd: await $.session.root(),
        model: e.model,
        sections: composed.sections.map(({id, scope}) => ({id, scope})),
      });
      if (response.agent === null) return composed;

      return {sections: fillSections(response.sections, composed.sections)};
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      $.ui.toast(`Agency left the system prompt unchanged: ${reason}`);
      return composed;
    }
  });
};

/** Runs the bundled Node script, which rejects by exiting non-zero. */
async function renderPrompt(
  $: EngineInterface,
  request: RenderRequest,
): Promise<RenderResponse> {
  const {exitCode, stdout, stderr} = await $.process.run(
    ["node", `${$.plugin.root}/${RENDER_SCRIPT}`],
    {stdin: JSON.stringify(request), timeoutMs: RENDER_TIMEOUT_MS},
  );
  if (exitCode !== 0) {
    throw new Error(stderr.trim() || `the render script exited ${exitCode}`);
  }

  const response: unknown = JSON.parse(stdout);
  if (!isRenderResponse(response)) {
    throw new TypeError("the render script printed an unexpected shape");
  }
  return response;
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
