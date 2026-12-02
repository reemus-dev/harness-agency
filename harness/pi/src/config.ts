import {z} from "zod";
import {
  type AgencyConfig as HarnessAgencyConfig,
  type Agent as HarnessAgent,
  type HarnessSchemas,
  SharedAgentSettingsShape,
} from "@reemus/harness-agency-core";

// The settings Pi adds to Agency's shared ones. `settings.yaml` writes each
// key as `pi.<key>`, and the loaded settings hold it without the prefix.

export const PiThinkingSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const DefaultSchema = z.literal("default");

const ToolSelectionSchema = z.strictObject({
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
});

const ResourceSelectionSchema = ToolSelectionSchema.extend({
  base: z.enum(["all", "default", "none"]),
});

const EnvSchema = z.record(z.string(), z.coerce.string());

const ModelTargetSchema = z.strictObject({
  model: z.union([DefaultSchema, z.string()]),
  thinking: z.union([DefaultSchema, PiThinkingSchema]),
  env: EnvSchema.default({}),
});

const VariantSchema = z.strictObject({
  description: z.string(),
  models: z.array(ModelTargetSchema).nonempty(),
});

const PiAgentSettingsSchema = z.strictObject({
  models: z.array(ModelTargetSchema).nonempty(),
  variants: z.record(z.string(), VariantSchema).default({}),
  tools: ToolSelectionSchema.optional(),
  skills: ResourceSelectionSchema.optional(),
  extensions: ResourceSelectionSchema.default({base: "default"}),
  flags: z.array(z.string()).default([]),
  env: EnvSchema.default({}),
});

const PiRootSettingsSchema = z.strictObject({
  tools: ToolSelectionSchema.optional(),
  skills: ResourceSelectionSchema.optional(),
});

type PiAgentShape = typeof PiAgentSettingsSchema.shape;
type PiRootShape = typeof PiRootSettingsSchema.shape;

export const PiHarnessSchemas: HarnessSchemas<PiAgentShape, PiRootShape> = {
  id: "pi",
  agent: PiAgentSettingsSchema,
  root: PiRootSettingsSchema,
  agentDefaults: ["tools", "skills"],
};

/** An agent's settings as Pi holds them: the shared keys plus Pi's own. */
export const AgentSettingsSchema = z.strictObject({
  ...SharedAgentSettingsShape,
  ...PiAgentSettingsSchema.shape,
});

export type AgentSettings = z.infer<typeof AgentSettingsSchema>;
export type AgentModelTarget = z.infer<typeof ModelTargetSchema>;
export type Agent = HarnessAgent<PiAgentShape>;
export type AgencyConfig = HarnessAgencyConfig<PiAgentShape, PiRootShape>;
