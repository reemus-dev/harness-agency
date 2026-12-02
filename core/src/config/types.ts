import {z} from "zod";

// ── Harnesses ─────────

export const HARNESS_IDS = ["pi", "claude"] as const;

export type HarnessId = (typeof HARNESS_IDS)[number];

/**
 * The settings one harness adds. In `settings.yaml` each key is written
 * `<id>.<key>`, and the loaded settings hold it without the prefix.
 */
export type HarnessSchemas<
  A extends z.ZodRawShape = z.ZodRawShape,
  R extends z.ZodRawShape = z.ZodRawShape,
> = {
  id: HarnessId;
  /** Agent keys. */
  agent: z.ZodObject<A>;
  /** Root keys. */
  root: z.ZodObject<R>;
  /** Root keys that are the default for the agent key of the same name. */
  agentDefaults: readonly (keyof A & keyof R & string)[];
};

// ── Agents ─────────

export const AgentModeSchema = z.enum(["primary", "subagent", "all"]);

/** The agent keys that mean the same in every harness. */
export const SharedAgentSettingsShape = {
  name: z.string().optional(),
  description: z.string().optional(),
  mode: AgentModeSchema,
  /** The harnesses the agent may run in. Left out, it means all of them. */
  harnesses: z.array(z.enum(HARNESS_IDS)).optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
};

const SharedAgentSettingsSchema = z.strictObject(SharedAgentSettingsShape);

export type AgentMode = z.infer<typeof AgentModeSchema>;

/** The shared agent keys plus one harness's own, without their prefix. */
export type AgentSettings<A extends z.ZodRawShape = z.ZodRawShape> = z.infer<
  typeof SharedAgentSettingsSchema
> &
  z.infer<z.ZodObject<A>>;

export type Agent<A extends z.ZodRawShape = z.ZodRawShape> = {
  id: string;
  path: string;
  scope: AgencyConfigScope;
  settings: AgentSettings<A>;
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

/** The root keys that mean the same in every harness. */
export const SharedRootSettingsShape = {
  defaultAgent: z.string().nullable().optional(),
  disableAgents: z.array(z.string()).optional(),
};

const SharedRootSettingsSchema = z.strictObject(SharedRootSettingsShape);

/**
 * The shared root keys plus one harness's own, without their prefix.
 * `defaultAgent` is already resolved for the harness.
 */
export type AgencySettings<R extends z.ZodRawShape = z.ZodRawShape> = z.infer<
  typeof SharedRootSettingsSchema
> &
  Partial<z.infer<z.ZodObject<R>>>;

export type AgencyConfigScope = "global" | "project";

export type AgencyConfigDir = {
  scope: AgencyConfigScope;
  path: string;
  agentsPath: string;
  templatesPath: string;
};

export type AgencyConfig<
  A extends z.ZodRawShape = z.ZodRawShape,
  R extends z.ZodRawShape = z.ZodRawShape,
> = {
  settings: AgencySettings<R>;
  /** The usable agents this harness may run. */
  agents: readonly Agent<A>[];
  disabledAgents: readonly Agent<A>[];
  invalidAgents: readonly InvalidAgent[];
  agentOverrides: readonly AgentOverride[];
  dirs: {global: AgencyConfigDir; project: AgencyConfigDir};
};
