import os from "node:os";
import path from "node:path";
import {expect, test} from "vitest";
import {
  createPromptRenderer,
  loadAgencyConfig,
} from "@reemus/harness-agency-core";
import {renderClaudePrompt} from "../harness/claude/src/prompt.js";
import {PiHarnessSchemas} from "../harness/pi/src/config.js";
import {buildTemplateVars} from "../harness/pi/src/prompt/template-vars.js";

const FIXTURE = path.resolve(import.meta.dirname, "../harness/claude/fixture");
const MODEL_ID = "parity-model";

const CLAUDE_HARNESS_LINE = "Harness: claude, Claude Code, false, true";
const PI_HARNESS_LINE = "Harness: pi, Pi, true, false";

// One agent definition must render the same text in every harness, as long as
// it reads only the shared variables. Those that name the harness differ.
test("Pi and Claude Code render the fixture agent to the same prompt", async () => {
  const claude = await renderClaudePrompt({root: FIXTURE, model: MODEL_ID});
  const pi = await renderWithPiVariables();

  expect(claude.preamble).toContain(CLAUDE_HARNESS_LINE);
  expect(pi.preamble).toContain(PI_HARNESS_LINE);
  expect({
    ...claude,
    preamble: claude.preamble.replace(CLAUDE_HARNESS_LINE, PI_HARNESS_LINE),
  }).toEqual(pi);

  expect(claude.preamble).toContain(`working in ${process.cwd()} on`);
  expect(claude.preamble).toContain(
    `You run as ${os.userInfo().username}, whose home is ${os.homedir()}.`,
  );
  expect(claude.preamble).toContain("AGENCY-FIXTURE-7Q2");
  expect(claude.preamble).toContain("This note comes from the project scope.");
  expect(claude.sections.environment).toMatch(
    /^- Model: parity-model\n- Date: \d{4}-\d{2}-\d{2}$/u,
  );
});

async function renderWithPiVariables() {
  const config = await loadAgencyConfig({
    globalDir: path.join(FIXTURE, "home", ".agents", "agency"),
    cwd: path.join(FIXTURE, "project"),
    harness: PiHarnessSchemas,
  });
  const agent = config.agents.find(
    ({id}) => id === config.settings.defaultAgent,
  );
  if (!agent) throw new Error("The fixture has no default agent");

  const renderPrompt = await createPromptRenderer([
    config.dirs.global.templatesPath,
    config.dirs.project.templatesPath,
  ]);
  return renderPrompt({
    agent,
    vars: buildTemplateVars({
      systemPromptOptions: {cwd: process.cwd()},
      subagents: [],
      selectedModel: model(MODEL_ID),
      parentSessionId: null,
      selectedTools: [],
      selectedSkills: [],
      allTools: [],
    }),
  });
}

type PiModel = NonNullable<
  Parameters<typeof buildTemplateVars>[0]["selectedModel"]
>;

function model(id: string): PiModel {
  return {
    id,
    provider: "test",
    name: id,
    api: "test-api",
    baseUrl: "https://example.test",
    reasoning: false,
    input: ["text"],
    cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
    contextWindow: 100_000,
    maxTokens: 8000,
  };
}
