import os from "node:os";
import path from "node:path";
import {z} from "zod";
import {
  type AgentPromptOutput,
  createPromptRenderer,
  loadAgencyConfig,
} from "@reemus/harness-agency-core";
import {formatLocalDate} from "@reemus/harness-agency-core/utils/date";
import {ClaudeHarnessSchemas} from "./config.js";

export const RenderInputSchema = z.strictObject({
  root: z.string().min(1),
  model: z.string(),
});

/** Renders the default agent of an Agency root with Claude Code's variables. */
export async function renderClaudePrompt(
  input: z.infer<typeof RenderInputSchema>,
): Promise<AgentPromptOutput> {
  // [UNTIL] The mod's Agency folders are settled: the root's `home` and
  // `project` folders stand in for the home directory and the project.
  const config = await loadAgencyConfig({
    globalDir: path.join(input.root, "home", ".agents", "agency"),
    cwd: path.join(input.root, "project"),
    harness: ClaudeHarnessSchemas,
  });

  const agentId = config.settings.defaultAgent;
  const agent = config.agents.find(({id}) => id === agentId);
  if (!agent) {
    throw new Error(
      agentId
        ? `No usable agent "${agentId}" in ${config.dirs.global.path}`
        : `No defaultAgent set in ${config.dirs.global.path}`,
    );
  }

  const renderPrompt = await createPromptRenderer([
    config.dirs.global.templatesPath,
    config.dirs.project.templatesPath,
  ]);
  return renderPrompt({
    agent,
    vars: {
      cwd: process.cwd(),
      date: formatLocalDate(new Date()),
      platform: os.platform(),
      modelId: input.model,
    },
  });
}
