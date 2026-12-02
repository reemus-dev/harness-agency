import type {AsyncLocalStorage} from "node:async_hooks";
import {
  type Context,
  type Emitter,
  type Liquid,
  type Parser,
  Tag,
  type TagToken,
  type Template,
  type TopLevelToken,
  toPromise,
} from "liquidjs";
import {type LayoutState, placePart} from "./layout.js";
import type {PromptSource, trackPromptSources} from "./sources.js";
import {trimPromptBlankLines} from "./text.js";

export type PromptRenderState = {
  agentPath: string;
  sections: Map<string, string>;
  sources: Record<string, PromptSource>;
  trackSources: boolean;
  inSection: boolean;
  /** Set for a layout render, which keeps each section at its place. */
  layout?: LayoutState;
};

export function registerPromptSection(
  liquid: Liquid,
  renders: AsyncLocalStorage<PromptRenderState>,
  templatePaths: ReadonlyMap<string, string>,
  renderWithSources: ReturnType<typeof trackPromptSources>,
) {
  liquid.registerTag(
    "section",
    class extends Tag {
      private readonly sectionName: string;
      private readonly templates: Template[] = [];

      constructor(
        token: TagToken,
        tokens: TopLevelToken[],
        engine: Liquid,
        parser: Parser,
      ) {
        super(token, tokens, engine);

        const name = token.args
          .trim()
          .match(/^(["'])([a-z][a-z0-9_-]*)\1$/u)?.[2];
        if (!name || name === "preamble") {
          throw new SyntaxError(
            'Section names must be quoted lowercase identifiers other than "preamble"',
          );
        }

        this.sectionName = name;

        const stream = parser
          .parseStream(tokens)
          .on("tag:endsection", () => stream.stop())
          .on("template", (template: Template) => this.templates.push(template))
          .on("end", () => {
            throw new SyntaxError(`Unclosed section "${name}"`);
          });

        stream.start();
      }

      override async render(ctx: Context, emitter: Emitter) {
        const state = renders.getStore();
        if (!state) {
          throw new TypeError("Section rendered outside an agent prompt");
        }

        const name = this.sectionName;
        if (state.inSection) {
          throw new SyntaxError("Section declarations cannot be nested");
        }
        if (state.sections.has(name)) {
          throw new SyntaxError(`Duplicate section "${name}"`);
        }

        state.inSection = true;

        try {
          const render = (): Promise<string> => {
            return toPromise(
              liquid.renderer.renderTemplates(this.templates, ctx),
            );
          };

          // A section owns an independent output buffer and source tree. It
          // must not be attributed as text emitted into its enclosing partial.
          const source = state.trackSources
            ? await renderWithSources(
                templatePaths.get(this.token.file ?? "") ?? state.agentPath,
                render,
                true,
              )
            : undefined;

          const text = source
            ? source.text
            : trimPromptBlankLines(await render());
          state.sections.set(name, text);

          if (source) {
            state.sources[name] = source;
          }
        } finally {
          state.inSection = false;
        }

        if (state.layout) {
          const text = state.sections.get(name) ?? "";
          placePart(state.layout, emitter, {kind: "section", name, text});
        }
      }
    },
  );
}
