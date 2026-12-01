import os from "node:os";
import path from "node:path";
import {text} from "node:stream/consumers";
import {z} from "zod";
import {
  createPromptRenderer,
  loadAgencyConfig,
} from "@reemus/harness-agency-core";
import {formatLocalDate} from "@reemus/harness-agency-core/utils/date";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";

// The mod's hook runs this file with Node, since the mod runtime has none.
// It reads one JSON object on stdin and prints one JSON object on stdout.

const InputSchema = z.strictObject({
  root: z.string().min(1),
  model: z.string(),
});

async function render(input: z.infer<typeof InputSchema>) {
  // [UNTIL] The mod's Agency folders are settled: the root's `home` and
  // `project` folders stand in for the home directory and the project.
  const config = await loadAgencyConfig({
    homedir: path.join(input.root, "home"),
    cwd: path.join(input.root, "project"),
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

  const renderPrompt = await createPromptRenderer(config);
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

try {
  const input = InputSchema.parse(JSON.parse(await text(process.stdin)));
  process.stdout.write(JSON.stringify(await render(input)));
} catch (error) {
  process.stderr.write(`${errorMessage(error)}\n`);
  process.exitCode = 1;
}
