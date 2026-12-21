import type {ThinkingLevel} from "@earendil-works/pi-agent-core";
import type {
  BuildSystemPromptOptions,
  ExtensionAPI,
  ExtensionContext,
  NormalizedBuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent";
import {
  type AgentPromptSources,
  createPromptRenderer,
  loadAgencyConfig,
  type PromptRenderer,
} from "@reemus/harness-agency-core";
import {type AgencyConfig, type Agent, PiHarnessSchemas} from "../config.js";
import {normalizePromptOptions} from "../prompt/pi-prompt.js";
import {buildTemplateVars} from "../prompt/template-vars.js";
import {warn} from "../warnings.js";
import type {AgencyMode, AgencyModeConfig} from "./mode.js";
import {
  readModelThinkingDefaults,
  setModelAndThinking,
} from "./model-thinking.js";
import {
  appendAgentSelectionEntry,
  appendBaselineToolsEntry,
  readBaselineToolsEntry,
} from "./persistence.js";
import {
  type ResolutionWarning,
  resolveModel,
  resolveSkills,
  resolveThinking,
  resolveTools,
} from "./resolution.js";
import {clearAgentStatus, setAgentStatus} from "./tui.js";

export type AgentModelThinkingOverrides = {
  model: boolean;
  thinking?: ThinkingLevel;
};

export type AgentModelThinkingActivation =
  | AgentModelThinkingOverrides
  | "preserve";

/**
 * Owns the active agent and prompt renderer across config reloads. Model and
 * thinking resolve against Pi's global settings.json default. Tools resolve
 * against the live active set, with the baseline tool set used to restore
 * "Default Pi".
 */
export class AgentRuntime {
  private activeAgent: Agent | undefined;
  private promptSectionOrder: readonly string[] | undefined;

  private constructor(
    private readonly pi: ExtensionAPI,
    /** Whether this session reads the project's Agency config. */
    readonly projectTrusted: boolean,
    public config: AgencyConfig,
    private readonly baselineTools: readonly string[],
    private baselineRecorded: boolean,
    private renderAgentPrompt: PromptRenderer,
    private readonly mode: AgencyMode,
  ) {}

  /**
   * Resolves the baseline tools before any agent mutates them, then applies the
   * injected activation: in subagent mode a failed activation throws (a child
   * must not run as plain Pi), in primary mode the persisted choice or
   * configured default applies.
   */
  static async create(params: {
    pi: ExtensionAPI;
    ctx: ExtensionContext;
    mode: AgencyMode;
    projectTrusted: boolean;
  }): Promise<AgentRuntime> {
    const {pi, ctx, mode, projectTrusted} = params;
    const {config, renderAgentPrompt} = await loadRuntimeConfig(
      ctx,
      mode,
      projectTrusted,
    );

    // Pi restores the transcript's last tool set on resume, which is an
    // agent's when one was active, so prefer the baseline recorded when
    // an agent was first applied. Otherwise the live set is the baseline.
    const recordedTools = readBaselineToolsEntry(ctx);

    const runtime = new AgentRuntime(
      pi,
      projectTrusted,
      config,
      recordedTools ?? pi.getActiveTools(),
      recordedTools !== undefined,
      renderAgentPrompt,
      mode,
    );

    await mode.activate(runtime, ctx);

    return runtime;
  }

  /** How this session runs: primary or subagent. */
  get sessionMode(): AgencyModeConfig {
    return this.mode;
  }

  /**
   * Reloads config and prompt rendering, then lets the mode's activation
   * re-apply the agent against the new config.
   */
  async reload(ctx: ExtensionContext) {
    const previous = {
      config: this.config,
      renderAgentPrompt: this.renderAgentPrompt,
    };
    const {config, renderAgentPrompt} = await loadRuntimeConfig(
      ctx,
      this.mode,
      this.projectTrusted,
    );

    this.config = config;
    this.renderAgentPrompt = renderAgentPrompt;

    const result = await this.mode.reapply(this, ctx);
    if (result === "keep-existing") {
      this.config = previous.config;
      this.renderAgentPrompt = previous.renderAgentPrompt;
    } else {
      this.promptSectionOrder = undefined;
    }
  }

  get agents() {
    return this.config.agents;
  }

  get disabledAgents() {
    return this.config.disabledAgents;
  }

  listSubagents() {
    return this.config.agents.filter(
      (agent) => agent.settings.mode !== "primary",
    );
  }

  /** Currently active Agency agent, if any. */
  getActiveAgent(): Agent | undefined {
    return this.activeAgent;
  }

  /** Configured default agent id, treating null as no default. */
  getDefaultAgentId() {
    return this.config.settings.defaultAgent ?? undefined;
  }

  /** Configured default agent, if it exists in loaded config. */
  getDefaultAgent(): Agent | undefined {
    const defaultAgentId = this.getDefaultAgentId();
    if (!defaultAgentId) return;
    return this.config.agents.find(({id}) => id === defaultAgentId);
  }

  /**
   * Sets the active Agency agent and applies its durable Pi state, leaving
   * prompt-local skills to be resolved when rendering the system prompt.
   */
  async setAgent(params: {
    ctx: ExtensionContext;
    agent: Agent;
    persist: boolean;
    modelThinking?: AgentModelThinkingActivation;
  }) {
    const {ctx, agent, persist, modelThinking} = params;
    const warnings: ResolutionWarning[] = [];

    const {tools, warning: toolsWarning} = resolveTools({
      selectors: agent.settings.tools,
      activeTools: this.pi.getActiveTools(),
      allTools: this.pi.getAllTools(),
    });
    if (toolsWarning) warnings.push(toolsWarning);

    // Model/thinking apply only in primary mode: subagents are separate
    // Pi processes configured via CLI flags at spawn. Automatic session
    // restoration preserves the model and thinking that Pi already restored.
    if (this.mode.kind === "primary" && modelThinking !== "preserve") {
      const target = firstModelTarget(agent);
      const defaults = await readModelThinkingDefaults(this.pi, ctx);
      const resolvedModel = resolveModel({
        modelId: target.model,
        models: ctx.modelRegistry.getAll(),
        defaultModel: defaults.model,
      });
      const resolvedThinking = resolveThinking({
        thinking: target.thinking,
        defaultThinking: defaults.thinking,
      });
      if (!modelThinking?.model && resolvedModel.warning) {
        warnings.push(resolvedModel.warning);
      }

      const model = modelThinking?.model ? ctx.model : resolvedModel.model;
      const thinking = modelThinking?.thinking ?? resolvedThinking;

      await setModelAndThinking(this.pi, ctx, {model, thinking});
    }

    notifyResolutionWarnings(ctx, agent, warnings);

    if (!this.baselineRecorded) {
      appendBaselineToolsEntry(this.pi, this.baselineTools);
      this.baselineRecorded = true;
    }
    this.pi.setActiveTools([...tools]);

    this.activeAgent = agent;
    this.promptSectionOrder = undefined;
    setAgentStatus(ctx, agent);

    if (persist) {
      appendAgentSelectionEntry(this.pi, agent.id);
    }
  }

  /**
   * Restores Default Pi — the global default model/thinking and the baseline
   * tool set — and clears the active agent. With no active agent, Pi state is
   * left untouched and only the explicit Default Pi selection is recorded when
   * asked.
   */
  async restoreBaseline(params: {ctx: ExtensionContext; persist: boolean}) {
    const {ctx, persist} = params;

    if (this.activeAgent) {
      if (this.mode.kind === "primary") {
        const defaults = await readModelThinkingDefaults(this.pi, ctx);
        await setModelAndThinking(this.pi, ctx, {
          model: defaults.model,
          thinking: defaults.thinking,
        });
      }

      this.pi.setActiveTools([...this.baselineTools]);

      this.activeAgent = undefined;
      this.promptSectionOrder = undefined;
      clearAgentStatus(ctx);
    }

    if (persist) {
      appendAgentSelectionEntry(this.pi, null);
    }
  }

  /** Only a successful live render establishes the active layout. */
  async renderActiveAgentSystemPrompt(params: {
    ctx: ExtensionContext;
    systemPromptOptions: BuildSystemPromptOptions;
    onRendered?: (source: AgentPromptSources) => void;
  }) {
    const agent = this.activeAgent;
    if (!agent) return;

    const rendered = await this.renderAgentSystemPrompt({...params, agent});
    this.promptSectionOrder ??= rendered.sectionOrder;
    return rendered;
  }

  /**
   * Previews use the active layout when established, otherwise their own
   * declaration order. Preview renders never establish a layout.
   */
  async renderAgentSystemPrompt(params: {
    ctx: ExtensionContext;
    systemPromptOptions: BuildSystemPromptOptions;
    agent: Agent;
    onRendered?: (source: AgentPromptSources) => void;
  }): Promise<{
    systemPromptOptions: NormalizedBuildSystemPromptOptions;
    sectionOrder: readonly string[];
    warnings: readonly ResolutionWarning[];
  }> {
    const {ctx, agent, onRendered} = params;
    const systemPromptOptions = await normalizePromptOptions(
      ctx,
      params.systemPromptOptions,
    );

    const target = firstModelTarget(agent);
    const subagents = this.listSubagents();
    const allTools = this.pi.getAllTools();

    // The thinking level is not a prompt variable, so only tools and
    // model are resolved here. Without a saved default, applying the agent
    // would keep the current model.
    const {model: defaultModel = ctx.model} = await readModelThinkingDefaults(
      this.pi,
      ctx,
    );
    const {tools, warning: toolsWarning} = resolveTools({
      selectors: agent.settings.tools,
      activeTools: this.pi.getActiveTools(),
      allTools,
    });
    const {model, warning: modelWarning} = resolveModel({
      modelId: target.model,
      models: ctx.modelRegistry.getAll(),
      defaultModel,
    });

    const selectedTools =
      agent === this.activeAgent ? this.pi.getActiveTools() : tools;
    const selectedModel = agent === this.activeAgent ? ctx.model : model;

    const selectedSkills = resolveSkills({
      selectors: agent.settings.skills,
      availableSkills: systemPromptOptions.skills ?? [],
      cwd: ctx.cwd,
    });

    const parentSessionId =
      this.mode.kind === "subagent" ? this.mode.parentSessionId : null;

    const output = await this.renderAgentPrompt({
      agent,
      vars: buildTemplateVars({
        systemPromptOptions,
        subagents,
        selectedModel,
        parentSessionId,
        selectedTools,
        selectedSkills,
        allTools,
      }),
      onRendered,
    });

    const sectionOrder =
      agent === this.activeAgent && this.promptSectionOrder !== undefined
        ? this.promptSectionOrder
        : Object.keys(output.sections);
    systemPromptOptions.customPrompt = output.preamble;

    for (const [name, content] of Object.entries(output.sections)) {
      if (content) systemPromptOptions.sections[name] = content;
    }
    systemPromptOptions.skills = [...selectedSkills];
    systemPromptOptions.selectedTools = [...selectedTools];
    // Pi's `model` section names the session's model, which an inactive
    // agent's preview replaces with its own.
    if (selectedModel) {
      const {id, name, provider} = selectedModel;
      systemPromptOptions.model = {id, name, provider};
    }

    const warnings = [toolsWarning, modelWarning].filter((w) => w !== null);

    return {systemPromptOptions, sectionOrder, warnings};
  }
}

function firstModelTarget(agent: Agent) {
  const target = agent.settings.models[0];
  if (!target) {
    throw new TypeError(`Agent "${agent.id}" has no model targets`);
  }
  return target;
}

/** Surfaces agent resolution warnings as Pi notifications. */
function notifyResolutionWarnings(
  ctx: ExtensionContext,
  agent: Agent,
  warnings: readonly ResolutionWarning[],
) {
  for (const warning of warnings) {
    switch (warning.kind) {
      case "unmatched-tools": {
        ctx.ui.notify(
          warn.unavailableToolSelectors(agent, warning.selectors),
          "warning",
        );
        break;
      }
      case "unavailable-model": {
        ctx.ui.notify(warn.unavailableModel(agent, warning.modelId), "warning");
        break;
      }
    }
  }
}

// ── Config ─────────

/** Loads config and creates the matching prompt renderer as one snapshot. */
async function loadRuntimeConfig(
  ctx: ExtensionContext,
  mode: AgencyMode,
  projectTrusted: boolean,
): Promise<{
  config: AgencyConfig;
  renderAgentPrompt: PromptRenderer;
}> {
  const config = await loadAgencyConfig({
    cwd: ctx.cwd,
    harness: PiHarnessSchemas,
    projectTrusted,
  });

  const renderAgentPrompt = await createPromptRenderer(
    config.dirs.map((dir) => dir.templatesPath),
  );

  // A child's parent has already said so.
  if (config.untrustedProjectDir && mode.kind === "primary") {
    ctx.ui.notify(warn.untrustedProject(ctx.cwd), "warning");
  }

  for (const agent of config.invalidAgents) {
    ctx.ui.notify(warn.invalidAgent(agent), "warning");
  }

  for (const override of config.agentOverrides) {
    ctx.ui.notify(warn.agentOverride(override), "warning");
  }

  return {config, renderAgentPrompt};
}
