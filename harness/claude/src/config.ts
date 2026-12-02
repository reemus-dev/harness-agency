import {z} from "zod";
import type {HarnessSchemas} from "@reemus/harness-agency-core";

// The settings Claude Code adds to Agency's shared ones. `settings.yaml`
// writes each key as `claude.<key>`.

const ClaudeAgentSchemas = {
  /**
   * Ids of Claude Code's own prompt sections to leave out. `"*"` names every
   * section.
   */
  excludeSections: z.array(z.string()).optional(),
};

export const ClaudeHarnessSchemas: HarnessSchemas<typeof ClaudeAgentSchemas> = {
  id: "claude",
  agent: ClaudeAgentSchemas,
  rootDefaults: ["excludeSections"],
};
