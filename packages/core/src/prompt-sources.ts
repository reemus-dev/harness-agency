import {AsyncLocalStorage} from "node:async_hooks";
import {
  type Context,
  type Emitter,
  IncludeTag,
  type Liquid,
  RenderTag,
} from "liquidjs";
import {trimPromptBlankLines} from "./prompt-text.js";

/** Text includes children. Repeated emissions remain separate nodes. */
export type PromptSource = {
  label: string;
  text: string;
  children: PromptSource[];
};

type PartialFrame = {
  emitter: Emitter;
  source: PromptSource | undefined;
};

type RenderTrace = {
  children: PromptSource[];
  starts: Map<PromptSource, number>;
  frames: PartialFrame[];
  depth: number;
  detached: number;
};

/** Observes Liquid's existing emitters without modifying their contents. */
export function trackPromptSources(
  liquid: Liquid,
  paths: ReadonlyMap<string, string>,
) {
  const traces = new AsyncLocalStorage<RenderTrace>();
  const renderTemplates = liquid.renderer.renderTemplates.bind(liquid.renderer);

  liquid.renderer.renderTemplates = function* (templates, ctx, emitter) {
    const trace = traces.getStore();
    if (!trace) return yield* renderTemplates(templates, ctx, emitter);

    // Capture, layout blocks, and dynamic filenames render into private buffers.
    // Their later transformations cannot safely be attributed to original spans.
    const detached = trace.depth > 0 && emitter === undefined;
    const frame = trace.frames.at(-1);
    const file = templates[0]?.token.file;
    const label = file ? paths.get(file) : undefined;
    const source =
      trace.detached === 0 &&
      frame &&
      !frame.source &&
      frame.emitter === emitter &&
      label
        ? ({label, text: "", children: []} satisfies PromptSource)
        : undefined;
    const start = emitter?.buffer.length ?? 0;
    if (frame && source) frame.source = source;

    trace.depth++;
    if (detached) trace.detached++;
    try {
      const result = yield* renderTemplates(templates, ctx, emitter);
      if (source && emitter) {
        source.text = emitter.buffer.slice(start);
        trace.starts.set(source, start);
        const parent = trace.frames.at(-2)?.source;
        if (source.text) (parent?.children ?? trace.children).push(source);
      }
      return result;
    } finally {
      trace.depth--;
      if (detached) trace.detached--;
      if (frame && source) frame.source = undefined;
    }
  };

  function* renderPartial(
    render: Generator<unknown, void, unknown>,
    emitter: Emitter,
  ): Generator<unknown, void, unknown> {
    const trace = traces.getStore();
    if (!trace || trace.detached > 0) return yield* render;

    trace.frames.push({emitter, source: undefined});
    try {
      yield* render;
    } finally {
      trace.frames.pop();
    }
  }

  liquid.registerTag(
    "render",
    class extends RenderTag {
      override *render(ctx: Context, emitter: Emitter) {
        yield* renderPartial(super.render(ctx, emitter), emitter);
      }
    },
  );
  liquid.registerTag(
    "include",
    class extends IncludeTag {
      override *render(ctx: Context, emitter: Emitter) {
        yield* renderPartial(super.render(ctx, emitter), emitter);
      }
    },
  );

  return async (
    label: string,
    render: () => Promise<string>,
    trimOuterBlankLines = false,
  ): Promise<PromptSource> => {
    const trace: RenderTrace = {
      children: [],
      starts: new Map(),
      frames: [],
      depth: 0,
      detached: 0,
    };
    const rendered = await traces.run(trace, render);
    if (!trimOuterBlankLines) {
      return {label, text: rendered, children: trace.children};
    }

    const text = trimPromptBlankLines(rendered);
    const start = rendered.indexOf(text);
    const end = start + text.length;
    const clip = (source: PromptSource): PromptSource[] => {
      // Starts refer to the shared emitter, including for nested partials.
      const sourceStart = trace.starts.get(source)!;
      const from = Math.max(start, sourceStart);
      const to = Math.min(end, sourceStart + source.text.length);
      if (from >= to) return [];
      return [
        {
          label: source.label,
          text: source.text.slice(from - sourceStart, to - sourceStart),
          children: source.children.flatMap(clip),
        },
      ];
    };
    return {label, text, children: trace.children.flatMap(clip)};
  };
}
