import {
  type BuildSystemPromptOptions,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type {
  AgentPromptSources,
  PromptSource,
} from "@reemus/harness-agency-core";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {agentLabel} from "../../labels.js";
import {buildOrderedSystemPrompt} from "../../prompt/layout.js";
import {
  attributePrompt,
  type ContextReport,
  measureContext,
  measurePromptResources,
  renderContextReport,
} from "../inspection/context-report.js";
import {getRequestCapture} from "../inspection/request-capture.js";
import type {AgentRuntime} from "../runtime.js";
import {CONTEXT_COMMAND_NAME} from "./names.js";

type RuntimeGetter = () => AgentRuntime | undefined;
type BaselineKey = ReturnType<typeof baselineKey>;
type Baseline = {key: BaselineKey; report: ContextReport};

/**
 * Registers before Agency's prompt hook so each render starts a fresh
 * observation.
 */
export function registerContextCommand(
  pi: ExtensionAPI,
  getRuntime: RuntimeGetter,
) {
  const capture = getRequestCapture(pi);
  let baseline: Baseline | undefined;
  let source: AgentPromptSources | undefined;
  let options: BuildSystemPromptOptions | undefined;
  let pending:
    | {key: BaselineKey; sources: PromptSource[]; hasHistory: boolean}
    | undefined;
  let captureNotice: string | undefined;

  pi.on("session_start", () => {
    baseline = undefined;
    source = undefined;
    options = undefined;
    pending = undefined;
    captureNotice = undefined;
  });

  pi.on("before_agent_start", (event) => {
    source = undefined;
    pending = undefined;
    // Pi shares this object across handlers. Read it only after the chain completes.
    options = event.systemPromptOptions;
  });

  pi.on("agent_start", (_, ctx) => {
    const key = baselineKey(getRuntime(), ctx);
    if (!options || sameBaseline(baseline?.key, key)) return;

    pending = {
      key,
      sources: promptSources(options, source),
      hasHistory: ctx.sessionManager
        .getBranch()
        .some(
          (entry) =>
            entry.type === "message" && entry.message.role === "assistant",
        ),
    };

    source = undefined;
    options = undefined;
  });

  pi.on("before_provider_request", (_event, ctx) => {
    const observation = pending;
    if (
      !observation ||
      !sameBaseline(observation.key, baselineKey(getRuntime(), ctx))
    ) {
      return;
    }

    // Freeze the first shared capture. Later requests still update the prompt view.
    pending = undefined;
    const captured = capture.latest;
    if (!captured) {
      captureNotice = "No request captured. Showing a local preview.";
      return;
    }
    if (!captured.ok) {
      captureNotice = `Capture failed (${captured.api}):\n${captured.error}\nShowing a local preview.`;
      return;
    }
    const {request, capturedAt} = captured;
    if (request.prompt && !request.baselinePrompt) {
      captureNotice =
        "The captured request has no instructions ahead of the conversation. Showing a local preview.";
      return;
    }

    const notes = [
      "Baseline retained until agent, configuration, model, or session changes, or an explicit capture.",
    ];
    if (observation.hasHistory) {
      notes.push(
        "Captured in an existing conversation, so it may include prior tool and prompt additions.",
      );
    }

    const runtime = getRuntime();
    baseline = {
      key: observation.key,
      report: {
        ...reportIdentity(runtime, ctx),
        capturedAt,
        prompt: measureContext(
          attributePrompt(request.baselinePrompt, observation.sources),
        ),
        tools: measureContext(request.tools),
        resources: measurePromptResources(request.baselinePrompt),
        notes,
      },
    };
    captureNotice = undefined;
  });

  pi.on("agent_end", () => {
    pending = undefined;
    source = undefined;
    options = undefined;
  });

  pi.registerCommand(CONTEXT_COMMAND_NAME, {
    description:
      "Show configured baseline context costs, excluding conversation history",
    getArgumentCompletions: (prefix) =>
      [
        {
          value: "capture",
          label: "capture",
          description: "Refresh the baseline through a confirmed model turn",
        },
      ].filter(({value}) => value.startsWith(prefix.trim())),
    handler: async (args, ctx) => {
      const arg = args.trim();

      if (arg !== "" && arg !== "capture") {
        ctx.ui.notify(`Usage: /${CONTEXT_COMMAND_NAME} [capture]`, "warning");
        return;
      }

      if (!ctx.isIdle()) {
        ctx.ui.notify("Context inspection requires an idle session", "warning");
        return;
      }

      try {
        if (arg === "capture") {
          const captured = await capture.refresh(ctx, () => {
            baseline = undefined;
            captureNotice = undefined;
          });
          if (!captured) return;

          await ctx.waitForIdle();
        }

        const runtime = getRuntime();
        const report = sameBaseline(baseline?.key, baselineKey(runtime, ctx))
          ? baseline!.report
          : await previewContext(pi, ctx, runtime);

        if (!report.capturedAt && captureNotice)
          report.notes.push(captureNotice);

        ctx.ui.notify(renderContextReport(report, ctx.ui.theme), "info");
      } catch (cause) {
        ctx.ui.notify(
          `Agency context inspection failed: ${errorMessage(cause)}`,
          "error",
        );
      }
    },
  });

  return (rendered: AgentPromptSources) => {
    source = rendered;
  };
}

async function previewContext(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  runtime: AgentRuntime | undefined,
): Promise<ContextReport> {
  let options = ctx.getSystemPromptOptions();
  let sectionOrder: readonly string[] = [];
  const agent = runtime?.getActiveAgent();
  let source: AgentPromptSources | undefined;

  if (agent && runtime) {
    const preview = await runtime.renderAgentSystemPrompt({
      ctx,
      agent,
      systemPromptOptions: options,
      onRendered: (rendered) => {
        source = rendered;
      },
    });

    options = preview.systemPromptOptions;
    sectionOrder = preview.sectionOrder;
  }

  const prompt = await buildOrderedSystemPrompt(ctx, options, sectionOrder);

  const active = new Set(pi.getActiveTools());
  const children = pi
    .getAllTools()
    .filter((tool) => active.has(tool.name) && tool.exposure !== "hidden")
    .map((tool): PromptSource => ({
      label: tool.name,
      text: JSON.stringify({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      }),
      children: [],
    }));

  const tools: PromptSource = {
    label: "Registered active definitions (preview)",
    text:
      children.length > 0
        ? `[${children.map((child) => child.text).join(",")}]`
        : "",
    children,
  };

  return {
    ...reportIdentity(runtime, ctx),
    capturedAt: undefined,
    prompt: measureContext(
      attributePrompt(prompt, promptSources(options, source)),
    ),
    tools: measureContext(tools),
    resources: measurePromptResources(prompt),
    notes: [
      "Local preview from Pi's base options. Changes from other extensions, including added context files, are not shown. The next model request captures the baseline.",
    ],
  };
}

function promptSources(
  options: BuildSystemPromptOptions,
  source: AgentPromptSources | undefined,
): PromptSource[] {
  const sources: PromptSource[] = [];

  if (source && source.preamble.text === options.customPrompt) {
    sources.push(source.preamble);
  } else if (options.customPrompt) {
    sources.push({
      label: "Custom system prompt",
      text: options.customPrompt,
      children: [],
    });
  }

  for (const [label, text] of Object.entries(options.sections ?? {})) {
    const captured = source?.sections[label];
    sources.push({
      label: `Section: ${label}`,
      text,
      children: captured?.text === text ? [captured] : [],
    });
  }

  for (const [label, text] of [
    ["Appended system prompt", options.appendSystemPrompt],
    ...(options.contextFiles ?? []).map((file) => [file.path, file.content]),
  ]) {
    if (label && text) sources.push({label, text, children: []});
  }

  return sources;
}

function reportIdentity(
  runtime: AgentRuntime | undefined,
  ctx: ExtensionContext,
) {
  const agent = runtime?.getActiveAgent();
  return {
    agent: agent ? agentLabel(agent) : "Default Pi",
    model: ctx.model
      ? `${ctx.model.provider}/${ctx.model.id}`
      : "No model selected",
    contextWindow: ctx.model?.contextWindow,
  };
}

function baselineKey(runtime: AgentRuntime | undefined, ctx: ExtensionContext) {
  return {
    runtime,
    config: runtime?.config,
    agent: runtime?.getActiveAgent(),
    model: ctx.model
      ? `${ctx.model.provider}/${ctx.model.id}/${ctx.model.api}/${ctx.model.contextWindow}`
      : undefined,
    cwd: ctx.cwd,
  };
}

function sameBaseline(a: BaselineKey | undefined, b: BaselineKey) {
  return (
    a !== undefined &&
    a.runtime === b.runtime &&
    a.config === b.config &&
    a.agent === b.agent &&
    a.model === b.model &&
    a.cwd === b.cwd
  );
}
