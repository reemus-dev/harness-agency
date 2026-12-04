import {z} from "zod";

// ── Harnesses ─────────

export const HARNESS_IDS = ["pi", "claude"] as const;

export type HarnessId = (typeof HARNESS_IDS)[number];

/**
 * The agent settings one harness adds. In `settings.yaml` each key is written
 * `<id>.<key>`, and the loaded settings hold it without the prefix.
 */
export type HarnessSchemas<A extends z.ZodRawShape = z.ZodRawShape> = {
  id: HarnessId;
  /** The harness's agent keys, each with the schema of its value. */
  agent: A;
  /** The agent keys the root may also set, as the default for every agent. */
  rootDefaults: readonly (keyof A & string)[];
};

// ── Agents ─────────

/** The agent keys that mean the same in every harness. */
export const SharedAgentSettingsSchema = z.strictObject({
  name: z.string().optional(),
  description: z.string().optional(),
  mode: z.enum(["primary", "subagent", "all"]),
  /** The harnesses the agent may run in. Left out, it means all of them. */
  harnesses: z.array(z.enum(HARNESS_IDS)).optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  /** Join each paragraph's wrapped lines before rendering. Off when left out. */
  unwrapProse: z.boolean().optional(),
});

/** The shared agent keys the root may also set, as the default for every agent. */
export const SHARED_ROOT_DEFAULTS = ["unwrapProse"] as const;

/** `S` is the settings of one harness, which join the shared ones. */
export type Agent<S = unknown> = {
  id: string;
  path: string;
  scope: AgencyConfigScope;
  settings: z.infer<typeof SharedAgentSettingsSchema> & S;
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

/**
 * The root keys that mean the same in every harness. A file may also write
 * `<id>.defaultAgent`, which replaces `defaultAgent` in that harness.
 */
export const SharedRootSettingsSchema = z.object({
  defaultAgent: z.string().nullable().optional(),
  disableAgents: z.array(z.string()).optional(),
});

/** The root settings as one harness sees them. */
export type AgencySettings = z.infer<typeof SharedRootSettingsSchema>;

export type AgencyConfigScope = "global" | "project";

export type AgencyConfigDir = {
  scope: AgencyConfigScope;
  path: string;
  agentsPath: string;
  templatesPath: string;
};

export type AgencyConfig<S = unknown> = {
  settings: AgencySettings;
  /** The usable agents this harness may run. */
  agents: readonly Agent<S>[];
  disabledAgents: readonly Agent<S>[];
  invalidAgents: readonly InvalidAgent[];
  agentOverrides: readonly AgentOverride[];
  /** The folders the config was read from, global first. */
  dirs: readonly AgencyConfigDir[];
  /**
   * The project's Agency folder, left unread because the project is not
   * trusted.
   */
  untrustedProjectDir?: string;
};
