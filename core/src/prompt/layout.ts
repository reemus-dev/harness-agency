import {
  type Context,
  type Emitter,
  type Liquid,
  Tag,
  type TagToken,
  type TopLevelToken,
} from "liquidjs";
import {trimPromptBlankLines} from "./text.js";

/**
 * One piece of a rendered agent file, in output order. The `claude_` parts mark
 * where Claude Code's own prompt sections go and carry no text.
 */
export type PromptPart =
  | {kind: "text"; text: string}
  | {kind: "section"; name: string; text: string}
  | {kind: "claude_section"; id: string}
  | {kind: "claude_sections_remaining"}
  | {kind: "claude_cache_boundary"};

type PlacedPart = Exclude<PromptPart, {kind: "text"}>;

/** Where each placed part sits in the output of one layout render. */
export type LayoutState = {
  marks: {offset: number; part: PlacedPart}[];
  /** Nested template renders in progress. */
  depth: number;
  /** Those of them that write to a buffer of their own, as `capture` does. */
  buffered: number;
};

export function createLayoutState(): LayoutState {
  return {marks: [], depth: 0, buffered: 0};
}

/** Records a part at the point the output has reached. */
export function placePart(
  layout: LayoutState,
  emitter: Emitter,
  part: PlacedPart,
): void {
  if (layout.buffered > 0 || typeof emitter.buffer !== "string") {
    throw new SyntaxError(
      `The ${part.kind} tag has no position in the prompt inside a section, a capture, or another block that buffers its output`,
    );
  }
  layout.marks.push({offset: emitter.buffer.length, part});
}

/** Splits rendered output at its marks. Blank text and sections are left out. */
export function buildPromptParts(
  text: string,
  layout: LayoutState,
): PromptPart[] {
  const parts: PromptPart[] = [];
  let from = 0;

  const addTextUntil = (to: number) => {
    const between = trimPromptBlankLines(text.slice(from, to));
    if (between) parts.push({kind: "text", text: between});
    from = to;
  };

  for (const {offset, part} of layout.marks) {
    addTextUntil(offset);
    if (part.kind !== "section" || part.text) parts.push(part);
  }
  addTextUntil(text.length);

  return parts;
}

/**
 * Registers the tags that place Claude Code's prompt sections. They render
 * nothing, and outside a layout render they do nothing.
 */
export function registerLayoutTags(
  liquid: Liquid,
  currentLayout: () => LayoutState | undefined,
) {
  trackBufferedRenders(liquid, currentLayout);

  liquid.registerTag(
    "claude_section",
    class extends Tag {
      private readonly id: string;

      constructor(token: TagToken, tokens: TopLevelToken[], engine: Liquid) {
        super(token, tokens, engine);

        const id = token.args.trim().match(/^(["'])([^\s"']+)\1$/u)?.[2];
        if (!id) {
          throw new SyntaxError("claude_section takes one quoted section id");
        }
        this.id = id;
      }

      override render(_ctx: Context, emitter: Emitter) {
        const layout = currentLayout();
        if (layout) {
          placePart(layout, emitter, {kind: "claude_section", id: this.id});
        }
      }
    },
  );

  for (const kind of [
    "claude_sections_remaining",
    "claude_cache_boundary",
  ] as const) {
    liquid.registerTag(
      kind,
      class extends Tag {
        constructor(token: TagToken, tokens: TopLevelToken[], engine: Liquid) {
          super(token, tokens, engine);
          if (token.args.trim()) {
            throw new SyntaxError(`${kind} takes no arguments`);
          }
        }

        override render(_ctx: Context, emitter: Emitter) {
          const layout = currentLayout();
          if (layout) placePart(layout, emitter, {kind});
        }
      },
    );
  }
}

/**
 * Counts the renders that write to their own buffer. Liquid hands a nested
 * render its parent's emitter, except where a tag such as `capture` collects
 * the output. A part placed there would have no position in the prompt.
 */
function trackBufferedRenders(
  liquid: Liquid,
  currentLayout: () => LayoutState | undefined,
) {
  const renderTemplates = liquid.renderer.renderTemplates.bind(liquid.renderer);

  liquid.renderer.renderTemplates = function* (templates, ctx, emitter) {
    const layout = currentLayout();
    const buffered =
      layout !== undefined && layout.depth > 0 && emitter === undefined;

    if (layout) layout.depth++;
    if (layout && buffered) layout.buffered++;
    try {
      const rendered: unknown = yield* renderTemplates(templates, ctx, emitter);
      return rendered;
    } finally {
      if (layout) layout.depth--;
      if (layout && buffered) layout.buffered--;
    }
  };
}
