import {z} from "zod";
import type {
  AgencyConfig as HarnessAgencyConfig,
  HarnessSchemas,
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

export const PiAgentSettingsSchema = z.strictObject({
  models: z.array(ModelTargetSchema).nonempty(),
  variants: z.record(z.string(), VariantSchema).default({}),
  tools: ToolSelectionSchema.optional(),
  skills: ResourceSelectionSchema.optional(),
  extensions: ResourceSelectionSchema.default({base: "default"}),
  flags: z.array(z.string()).default([]),
  env: EnvSchema.default({}),
});

export const PiHarnessSchemas: HarnessSchemas<
  typeof PiAgentSettingsSchema.shape
> = {
  id: "pi",
  agent: PiAgentSettingsSchema.shape,
  rootDefaults: ["tools", "skills"],
};

export type AgencyConfig = HarnessAgencyConfig<
  z.infer<typeof PiAgentSettingsSchema>
>;
export type Agent = AgencyConfig["agents"][number];
/** An agent's settings as Pi holds them: the shared keys plus Pi's own. */
export type AgentSettings = Agent["settings"];
export type AgentModelTarget = z.infer<typeof ModelTargetSchema>;
