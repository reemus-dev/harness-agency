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

/**
 * A child runs in its parent's Pi config folder, where the parent resolved the
 * child's trust and extensions, so its flags may not choose another.
 */
export const AGENT_DIR_FLAG_MESSAGE =
  "Subagents use their parent's Pi config folder. Set --agent-dir or PI_CODING_AGENT_DIR on the parent instead";

/** Whether `arg` is Pi's `--agent-dir` flag, in either form. */
export function isAgentDirFlag(arg: string): boolean {
  return arg === "--agent-dir" || arg.startsWith("--agent-dir=");
}

/**
 * Pi flags that would move the child off its run's session or out of the
 * interactive tab Agency controls.
 */
const RESERVED_PI_FLAGS: ReadonlySet<string> = new Set([
  "--session",
  "--session-id",
  "--session-dir",
  "--no-session",
  "--continue",
  "-c",
  "--resume",
  "-r",
  "--fork",
  "--mode",
  "--print",
  "-p",
  "--export",
  "--help",
  "-h",
  "--version",
  "-v",
  "--list-models",
]);

/** The reason Agency refuses the reserved Pi flags in `args`, if it has any. */
export function reservedPiFlagsMessage(
  args: readonly string[],
): string | undefined {
  const reserved = args.filter((arg) => RESERVED_PI_FLAGS.has(arg));
  if (reserved.length === 0) return;
  return `Agency controls ${reserved.join(", ")} for subagents`;
}

const FlagsSchema = z
  .array(
    z.string().refine((flag) => !isAgentDirFlag(flag), AGENT_DIR_FLAG_MESSAGE),
  )
  .superRefine((flags, ctx) => {
    const message = reservedPiFlagsMessage(flags);
    if (message) ctx.addIssue({code: "custom", message});
  });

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
  flags: FlagsSchema.default([]),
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
