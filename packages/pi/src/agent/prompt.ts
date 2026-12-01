import {AsyncLocalStorage} from "node:async_hooks";
import {existsSync, readFileSync} from "node:fs";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {Liquid} from "liquidjs";
import {errorMessage} from "../utils/errors.js";
import {readdirIfExists} from "../utils/filesystem.js";
import {
  type PromptRenderState,
  registerPromptSection,
} from "./prompt-section.js";
import type {PromptSource} from "./prompt-sources.js";
import {trackPromptSources} from "./prompt-sources.js";
import {stripPrettierDirectives} from "./prompt-text.js";
import type {AgencyConfig, Agent} from "./types.js";

export type {PromptSource} from "./prompt-sources.js";

const TEMPLATE_EXT = ".md";

export type AgentPromptOutput = {
  preamble: string;
  sections: Record<string, string>;
};

export type AgentPromptSources = {
  preamble: PromptSource;
  sections: Record<string, PromptSource>;
};

export type PromptRenderInput = {
  agent: Pick<Agent, "id" | "path" | "promptTemplate">;
  /** The scope templates read. Each harness builds its own. */
  vars: Readonly<Record<string, unknown>>;
  onRendered?: (sources: AgentPromptSources) => void;
};

export type PromptRenderer = (
  input: PromptRenderInput,
) => Promise<AgentPromptOutput>;

/** Creates a prompt renderer bound to loaded config and template partials. */
export async function createPromptRenderer(
  config: AgencyConfig,
): Promise<PromptRenderer> {
  const templates = await loadTemplates(config.dirs);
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
        // Globals cross the isolated scope of Liquid's render tag.
        const render = (): Promise<string> => {
          return liquid.parseAndRender(
            stripPrettierDirectives(input.agent.promptTemplate),
            undefined,
            {globals: input.vars},
          );
        };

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
      throw new Error(
        `Agency: failed to render agent "${input.agent.id}": ${errorMessage(error)}`,
        {cause: error},
      );
    }
  };
}

/**
 * Loads `.md` partials by extensionless name, with project templates overriding
 * global templates of the same name.
 */
async function loadTemplates(
  paths: AgencyConfig["dirs"],
): Promise<ReadonlyMap<string, {path: string; text: string}>> {
  const partials = new Map<string, {path: string; text: string}>();

  const globalTemplates = await readdirIfExists(paths.global.templatesPath);
  const projectTemplates = await readdirIfExists(paths.project.templatesPath);

  const templateFilePaths: string[] = [
    ...(globalTemplates ?? []),
    ...(projectTemplates ?? []),
  ];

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
