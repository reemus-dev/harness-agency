import {AsyncLocalStorage} from "node:async_hooks";
import {existsSync, readFileSync} from "node:fs";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {Liquid} from "liquidjs";
import type {Agent} from "../config/types.js";
import {errorMessage} from "../utils/errors.js";
import {readdirIfExists} from "../utils/filesystem.js";
import {
  buildPromptParts,
  createLayoutState,
  type PromptPart,
  registerLayoutTags,
} from "./layout.js";
import {type PromptRenderState, registerPromptSection} from "./section.js";
import {type PromptSource, trackPromptSources} from "./sources.js";
import {stripPrettierDirectives} from "./text.js";

const TEMPLATE_EXT = ".md";

export type AgentPromptOutput = {
  preamble: string;
  sections: Record<string, string>;
};

export type AgentPromptSources = {
  preamble: PromptSource;
  sections: Record<string, PromptSource>;
};

type PromptRenderInput = {
  agent: Pick<Agent, "id" | "path" | "promptTemplate">;
  /** The scope templates read. Each harness builds its own. */
  vars: Readonly<Record<string, unknown>>;
  onRendered?: (sources: AgentPromptSources) => void;
};

export type PromptRenderer = (
  input: PromptRenderInput,
) => Promise<AgentPromptOutput>;

/** Renders an agent file to its ordered parts, each section at its place. */
export type PromptLayoutRenderer = (
  input: Pick<PromptRenderInput, "agent" | "vars">,
) => Promise<PromptPart[]>;

/**
 * Creates a prompt renderer bound to the partials in the template folders. A
 * later folder's partial replaces an earlier one of the same name.
 */
export async function createPromptRenderer(
  templateDirs: readonly string[],
): Promise<PromptRenderer> {
  const {liquid, renders, renderWithSources} =
    await createPromptEngine(templateDirs);

  return async (input) => {
    try {
      const state: PromptRenderState = {
        agentPath: input.agent.path,
        sections: new Map(),
        sources: {},
        trackSources: input.onRendered !== undefined,
        inSection: false,
      };

      return await renders.run(state, async () => {
        const render = () => renderAgentFile(liquid, input);

        const source = input.onRendered
          ? await renderWithSources(input.agent.path, render)
          : undefined;

        const preamble = source ? source.text : await render();
        if (!preamble.trim()) {
          throw new SyntaxError("Agent base instructions must not be empty");
        }

        if (source) {
          input.onRendered?.({preamble: source, sections: state.sources});
        }

        return {
          preamble,
          sections: Object.fromEntries(state.sections),
        };
      });
    } catch (error) {
      throw renderError(input.agent.id, error);
    }
  };
}

/**
 * Creates a layout renderer over the same partials. An agent file with no text
 * of its own is valid here, since it may only arrange a harness's sections.
 */
export async function createPromptLayoutRenderer(
  templateDirs: readonly string[],
): Promise<PromptLayoutRenderer> {
  const {liquid, renders} = await createPromptEngine(templateDirs);

  return async (input) => {
    try {
      const layout = createLayoutState();
      const state: PromptRenderState = {
        agentPath: input.agent.path,
        sections: new Map(),
        sources: {},
        trackSources: false,
        inSection: false,
        layout,
      };

      return await renders.run(state, async () =>
        buildPromptParts(await renderAgentFile(liquid, input), layout),
      );
    } catch (error) {
      throw renderError(input.agent.id, error);
    }
  };
}

// Globals cross the isolated scope of Liquid's render tag.
function renderAgentFile(
  liquid: Liquid,
  input: Pick<PromptRenderInput, "agent" | "vars">,
): Promise<string> {
  return liquid.parseAndRender(
    stripPrettierDirectives(input.agent.promptTemplate),
    undefined,
    {globals: input.vars},
  );
}

function renderError(agentId: string, cause: unknown) {
  return new Error(
    `Agency: failed to render agent "${agentId}": ${errorMessage(cause)}`,
    {cause},
  );
}

/** The Liquid engine with Agency's delimiters, partials, and tags. */
async function createPromptEngine(templateDirs: readonly string[]) {
  const templates = await loadTemplates(templateDirs);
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
  registerLayoutTags(liquid, () => renders.getStore()?.layout);

  return {liquid, renders, renderWithSources};
}

/** Loads `.md` partials by extensionless name. */
async function loadTemplates(
  templateDirs: readonly string[],
): Promise<ReadonlyMap<string, {path: string; text: string}>> {
  const partials = new Map<string, {path: string; text: string}>();

  const templateFilePaths: string[] = [];
  for (const dir of templateDirs) {
    templateFilePaths.push(...((await readdirIfExists(dir)) ?? []));
  }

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
