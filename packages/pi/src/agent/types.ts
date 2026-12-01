import {z} from "zod";

// ── Agents ─────────

const DefaultSchema = z.literal("default");

export const PiThinkingSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const AgentToolSelectionSchema = z.strictObject({
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
});

const AgentResourceSelectionSchema = AgentToolSelectionSchema.extend({
  base: z.enum(["all", "default", "none"]),
});

export const AgentSettingsModelSchema = z.union([DefaultSchema, z.string()]);

export const AgentSettingsThinkingSchema = z.union([
  DefaultSchema,
  PiThinkingSchema,
]);

const AgentEnvSchema = z.record(z.string(), z.coerce.string());

export const AgentModelTargetSchema = z.strictObject({
  model: AgentSettingsModelSchema,
  thinking: AgentSettingsThinkingSchema,
  env: AgentEnvSchema.default({}),
});

export const AgentVariantSchema = z.strictObject({
  description: z.string(),
  models: z.array(AgentModelTargetSchema).nonempty(),
});

export const AgentModeSchema = z.enum(["primary", "subagent", "all"]);

const AgentSettingsShape = {
  name: z.string(),
  description: z.string(),
  mode: AgentModeSchema,
  models: z.array(AgentModelTargetSchema).nonempty(),
  variants: z.record(z.string(), AgentVariantSchema),
  tools: AgentToolSelectionSchema,
  skills: AgentResourceSelectionSchema,
  extensions: AgentResourceSelectionSchema,
  flags: z.array(z.string()),
  env: AgentEnvSchema,
  metadata: z.record(z.string(), z.unknown()),
};

export const AgentSettingsSchema = z.strictObject({
  ...AgentSettingsShape,
  name: AgentSettingsShape.name.optional(),
  description: AgentSettingsShape.description.optional(),
  variants: AgentSettingsShape.variants.default({}),
  tools: AgentSettingsShape.tools.optional(),
  skills: AgentSettingsShape.skills.optional(),
  extensions: AgentSettingsShape.extensions.default({base: "default"}),
  flags: AgentSettingsShape.flags.default([]),
  env: AgentSettingsShape.env.default({}),
  metadata: AgentSettingsShape.metadata.default({}),
});

export type AgentMode = z.infer<typeof AgentModeSchema>;
export type AgentModelTarget = z.infer<typeof AgentModelTargetSchema>;
export type AgentVariant = z.infer<typeof AgentVariantSchema>;
export type AgentSettingsThinking = z.infer<typeof AgentSettingsThinkingSchema>;
export type AgentSettings = z.infer<typeof AgentSettingsSchema>;

export type Agent = {
  id: string;
  path: string;
  scope: AgencyConfigScope;
  settings: AgentSettings;
  promptTemplate: string;
};

export type InvalidAgent = {
  id: string;
  path: string;
  scope: AgencyConfigScope;
  reason: string;
};

export type AgentOverride = {
  id: string;
  replacedPath: string;
  replacementPath: string;
};

// ── Agency Config ─────────

export const AgencySettingsFileSchema = z.strictObject({
  tools: AgentToolSelectionSchema.optional(),
  skills: AgentResourceSelectionSchema.optional(),
  defaultAgent: z.string().nullable().optional(),
  disableAgents: z.array(z.string()).optional(),
  agents: z.record(z.string(), z.unknown()).optional(),
});

export type AgencySettings = Omit<
  z.infer<typeof AgencySettingsFileSchema>,
  "agents"
>;

export type AgencyConfigScope = "global" | "project";

export type AgencyConfigDir = {
  scope: AgencyConfigScope;
  path: string;
  agentsPath: string;
  templatesPath: string;
};

export type AgencyConfig = {
  settings: AgencySettings;
  agents: readonly Agent[];
  disabledAgents: readonly Agent[];
  invalidAgents: readonly InvalidAgent[];
  agentOverrides: readonly AgentOverride[];
  dirs: {global: AgencyConfigDir; project: AgencyConfigDir};
};
