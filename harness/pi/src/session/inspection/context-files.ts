import type {
  BuildSystemPromptOptions,
  ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import type {AgentPromptSources} from "@reemus/harness-agency-core";
import {warn} from "../../warnings.js";

type LoadedContextFile = {path: string; inPrompt: boolean};

export type ContextFileObserver = ReturnType<typeof observeContextFiles>;

/**
 * Checks the context files that each turn loads against the prompt it sends,
 * and warns once about a file that loaded too late for Agency to render.
 *
 * Registers before Agency's prompt hook, which reports its render here.
 */
export function observeContextFiles(pi: ExtensionAPI) {
  let options: BuildSystemPromptOptions | undefined;
  let rendered:
    | {section: string | undefined; paths: ReadonlySet<string>}
    | undefined;
  let lastTurn: readonly LoadedContextFile[] | undefined;
  const warned = new Set<string>();

  pi.on("session_start", () => {
    options = undefined;
    rendered = undefined;
    lastTurn = undefined;
    warned.clear();
  });

  pi.on("before_agent_start", (event) => {
    // Pi shares this object across handlers. Read it only after the chain completes.
    options = event.systemPromptOptions;
    rendered = undefined;
  });

  pi.on("agent_start", (_event, ctx) => {
    if (!options) return;
    const {contextFiles = [], sections, forceSystemPrompt} = options;
    options = undefined;

    const prompt = ctx.getSystemPrompt();
    lastTurn = contextFiles.map(({path, content}) => ({
      path,
      inPrompt: prompt.includes(content.trim()),
    }));

    // Without Agency's own section in the prompt, the order lost nothing.
    if (
      !rendered?.section ||
      sections?.project_context !== rendered.section ||
      forceSystemPrompt !== undefined
    ) {
      return;
    }

    const {paths} = rendered;
    const late = lastTurn
      .filter(({path, inPrompt}) => !inPrompt && !paths.has(path))
      .map(({path}) => path)
      .filter((path) => !warned.has(path));
    if (late.length === 0) return;

    for (const path of late) warned.add(path);
    ctx.ui.notify(warn.lateContextFiles(late), "warning");
  });

  return {
    /** The files of the last turn, or undefined before the session's first. */
    get lastTurn() {
      return lastTurn;
    },

    recordRender(source: AgentPromptSources) {
      rendered = {
        section: source.sections.project_context?.text,
        paths: new Set(options?.contextFiles?.map(({path}) => path)),
      };
    },
  };
}
