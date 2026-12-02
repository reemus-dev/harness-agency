import {z} from "zod";
import {
  buildSharedTemplateVars,
  createPromptLayoutRenderer,
  loadAgencyConfig,
} from "@reemus/harness-agency-core";
import {ClaudeHarnessSchemas} from "./config.js";
import {
  ArrangementSchema,
  arrangeSections,
  SectionScopeSchema,
} from "./layout.js";

export const RenderRequestSchema = z.strictObject({
  command: z.literal("render"),
  /** The session's project folder. */
  cwd: z.string().min(1),
  model: z.string(),
  /** Every section Claude Code composed, other mods' included, in order. */
  sections: z.array(
    z.strictObject({id: z.string(), scope: SectionScopeSchema}),
  ),
});

export type RenderRequest = z.infer<typeof RenderRequestSchema>;

/** `agent` is null when Agency has no default agent on Claude Code. */
export const RenderResponseSchema = z.union([
  z.strictObject({agent: z.null()}),
  z.strictObject({
    agent: z.strictObject({id: z.string(), name: z.string().nullable()}),
    ...ArrangementSchema.shape,
  }),
]);

export type RenderResponse = z.infer<typeof RenderResponseSchema>;

/**
 * Renders the default agent with Claude Code's variables and arranges it with
 * the sections Claude Code composed.
 */
export async function renderClaudePrompt(
  request: RenderRequest,
): Promise<RenderResponse> {
  const config = await loadAgencyConfig({
    cwd: request.cwd,
    harness: ClaudeHarnessSchemas,
  });

  const agentId = config.settings.defaultAgent ?? null;
  if (agentId === null) return {agent: null};

  const agent = config.agents.find(({id}) => id === agentId);
  if (!agent) {
    const invalid = config.invalidAgents.find(({id}) => id === agentId);
    throw new Error(
      invalid?.reason ?? `The default agent "${agentId}" is not available`,
    );
  }
  if (agent.settings.mode === "subagent") {
    throw new Error(`The default agent "${agentId}" is a subagent only`);
  }

  const renderLayout = await createPromptLayoutRenderer([
    config.dirs.global.templatesPath,
    config.dirs.project.templatesPath,
  ]);
  const parts = await renderLayout({
    agent,
    vars: buildSharedTemplateVars({
      harness: "claude",
      cwd: request.cwd,
      modelId: request.model,
    }),
  });

  return {
    agent: {id: agent.id, name: agent.settings.name ?? null},
    ...arrangeSections(
      parts,
      request.sections,
      agent.settings.excludeSections ?? [],
    ),
  };
}
