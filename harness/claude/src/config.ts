import {z} from "zod";
import type {HarnessSchemas} from "@reemus/harness-agency-core";

// The settings Claude Code adds to Agency's shared ones. `settings.yaml`
// writes each key as `claude.<key>`.

const ClaudeSettingsSchema = z.strictObject({
  /**
   * Ids of Claude Code's own prompt sections to leave out. `"*"` names every
   * section.
   */
  excludeSections: z.array(z.string()).optional(),
});

type ClaudeSettingsShape = typeof ClaudeSettingsSchema.shape;

export const ClaudeHarnessSchemas: HarnessSchemas<
  ClaudeSettingsShape,
  ClaudeSettingsShape
> = {
  id: "claude",
  agent: ClaudeSettingsSchema,
  root: ClaudeSettingsSchema,
  agentDefaults: ["excludeSections"],
};
