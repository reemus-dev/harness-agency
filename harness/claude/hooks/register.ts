import type {
  EngineInterface,
  PromptComposeSection,
  Register,
} from "claude-code";

const RENDER_SCRIPT = "dist/render.mjs";
const RENDER_TIMEOUT_MS = 10_000;

type RenderedPrompt = {
  preamble: string;
  sections: Record<string, string>;
};

export const register: Register = (on, options) => {
  const root = typeof options.root === "string" ? options.root.trim() : "";
  if (!root) return;

  on("prompt.compose", async ($, e, next) => {
    // The agent's prompt is for the main agent, not for a teammate it spawns.
    if (e.traits.includes("teammate")) return next(e);

    const composed = await next(e);

    let rendered: RenderedPrompt;
    try {
      rendered = await renderPrompt($, {root, model: e.model});
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      $.ui.toast(`Agency did not add its agent prompt: ${reason}`);
      return composed;
    }

    const sections: PromptComposeSection[] = [
      {id: "agency:preamble", scope: "session", text: rendered.preamble},
    ];
    for (const [name, text] of Object.entries(rendered.sections)) {
      if (text) sections.push({id: `agency:${name}`, scope: "session", text});
    }
    return {sections: [...composed.sections, ...sections]};
  });
};

/** Runs the bundled Node script, which rejects by exiting non-zero. */
async function renderPrompt(
  $: EngineInterface,
  input: {root: string; model: string},
): Promise<RenderedPrompt> {
  const {exitCode, stdout, stderr} = await $.process.run(
    ["node", `${$.plugin.root}/${RENDER_SCRIPT}`],
    {stdin: JSON.stringify(input), timeoutMs: RENDER_TIMEOUT_MS},
  );
  if (exitCode !== 0) {
    throw new Error(stderr.trim() || `the render script exited ${exitCode}`);
  }

  const output: unknown = JSON.parse(stdout);
  if (!isRenderedPrompt(output)) {
    throw new TypeError("the render script printed an unexpected shape");
  }
  return output;
}

function isRenderedPrompt(value: unknown): value is RenderedPrompt {
  if (typeof value !== "object" || value === null) return false;
  if (!("preamble" in value) || typeof value.preamble !== "string") {
    return false;
  }
  if (!("sections" in value)) return false;

  const {sections} = value;
  return (
    typeof sections === "object" &&
    sections !== null &&
    Object.values(sections).every((text) => typeof text === "string")
  );
}
