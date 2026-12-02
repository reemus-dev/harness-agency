import os from "node:os";
import path from "node:path";
import {afterEach, beforeEach, expect, test, vi} from "vitest";
import {
  AGENCY_DIR_ENV,
  createPromptRenderer,
  loadAgencyConfig,
} from "@reemus/harness-agency-core";
import {renderClaudePrompt} from "../harness/claude/src/prompt.js";
import {PiHarnessSchemas} from "../harness/pi/src/config.js";
import {buildTemplateVars} from "../harness/pi/src/prompt/template-vars.js";

const FIXTURE = path.resolve(import.meta.dirname, "../harness/claude/fixture");
const PROJECT = path.join(FIXTURE, "project");
const MODEL_ID = "parity-model";

const CLAUDE_HARNESS_LINE = "Harness: claude, Claude Code, false, true";
const PI_HARNESS_LINE = "Harness: pi, Pi, true, false";

beforeEach(() => {
  vi.stubEnv(AGENCY_DIR_ENV, path.join(FIXTURE, "agency"));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// One agent definition must render the same text in every harness, as long as
// it reads only the shared variables. Those that name the harness differ.
test("Pi and Claude Code render the fixture agent to the same text", async () => {
  const claude = await renderClaudePrompt({
    command: "render",
    cwd: PROJECT,
    model: MODEL_ID,
    sections: [],
  });
  const pi = await renderWithPiVariables();

  if (claude.agent === null)
    throw new Error("The fixture has no default agent");
  const [text, environment] = claude.sections;

  expect(claude.sections).toHaveLength(2);
  expect(text?.text).toContain(CLAUDE_HARNESS_LINE);
  expect(pi.preamble).toContain(PI_HARNESS_LINE);
  expect(text?.text?.replace(CLAUDE_HARNESS_LINE, PI_HARNESS_LINE)).toBe(
    pi.preamble.trim(),
  );
  expect(environment).toEqual({
    id: "agency:environment",
    scope: "session",
    text: pi.sections.environment,
  });

  expect(pi.preamble).toContain(`working in ${PROJECT} on ${os.platform()}`);
  expect(pi.preamble).toContain(
    `You run as ${os.userInfo().username}, whose home is ${os.homedir()}.`,
  );
  expect(pi.preamble).toContain("AGENCY-FIXTURE-7Q2");
  expect(pi.preamble).toContain("This note comes from the project scope.");
  expect(pi.sections.environment).toMatch(
    /^- Model: parity-model\n- Date: \d{4}-\d{2}-\d{2}$/u,
  );
});

async function renderWithPiVariables() {
  const config = await loadAgencyConfig({
    cwd: PROJECT,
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
      systemPromptOptions: {cwd: PROJECT},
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
