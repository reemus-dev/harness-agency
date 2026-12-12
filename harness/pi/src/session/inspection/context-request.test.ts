import {Type} from "typebox";
import {expect, test} from "vitest";
import {type Model, normalizeContext, type Tool} from "@earendil-works/pi-ai";
import {stream as streamAnthropic} from "@earendil-works/pi-ai/api/anthropic-messages";
import {stream as streamGoogleInteractions} from "@earendil-works/pi-ai/api/google-interactions";
import {convertResponsesMessages} from "@earendil-works/pi-ai/api/openai-responses-shared";
import {readRequestContext} from "./context-request.js";

const TOOLS = ["read", "grep", "bash"].map((name): Tool => ({
  name,
  description: `${name} tool`,
  parameters: Type.Object({}),
}));
const MODEL: Model<"anthropic-messages"> = {
  id: "fixture-model",
  provider: "fixture",
  name: "Fixture model",
  api: "anthropic-messages",
  baseUrl: "https://example.test",
  reasoning: false,
  input: ["text"],
  cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
  contextWindow: 4096,
  maxTokens: 1024,
};

test("Responses capture separates the first tools and instructions from later updates and rejects invalid declarations", async () => {
  const model: Model<"openai-codex-responses"> = {
    ...MODEL,
    api: "openai-codex-responses",
  };
  const [first, ...later] = TOOLS;
  const input = convertResponsesMessages(
    model,
    normalizeContext({
      messages: [
        {role: "system", content: "Base", toolsAdded: [first!], timestamp: 0},
        {role: "user", content: "Continue", timestamp: 1},
        {
          role: "system",
          content: "Updated instructions",
          toolsAdded: later,
          timestamp: 2,
        },
      ],
    }),
    new Set(),
    {
      supportsMidConvoSystemMessages: true,
      supportsAdditionalTools: true,
    },
  );
  const payload = {model: model.id, input};
  expect(readRequestContext(payload, model.api)).toMatchObject({
    ok: true,
    request: {
      baselinePrompt: "Base",
      prompt: expect.stringMatching(/^Base\n[\s\S]*\nUpdated instructions$/u),
      tools: {children: [{label: first!.name}]},
    },
  });
  expect(
    readRequestContext(
      {
        ...payload,
        input: [
          ...input,
          {
            type: "additional_tools",
            role: "developer",
            tools: [{type: "unsupported"}],
          },
        ],
      },
      model.api,
    ).ok,
  ).toBe(false);
});

test("Anthropic capture reads tools that Pi adds and removes mid-conversation", async () => {
  const model: Model<"anthropic-messages"> = {
    ...MODEL,
    compat: {
      supportsMidConvoSystemMessages: true,
      supportsMidConvoToolChanges: true,
    },
  };
  const [first, second] = TOOLS;
  // Pi exports no request builder, so stop its stream at the payload hook.
  let payload: unknown;
  const response = await streamAnthropic(
    model,
    normalizeContext({
      messages: [
        {role: "system", content: "Base", toolsAdded: [first!], timestamp: 0},
        {role: "user", content: "Continue", timestamp: 1},
        {
          role: "system",
          content: "Updated instructions",
          toolsAdded: [second!],
          toolsRemoved: [{name: first!.name}],
          timestamp: 2,
        },
      ],
    }),
    {
      apiKey: "fixture",
      onPayload: (request) => {
        payload = request;
        throw new Error("Request stopped before sending");
      },
    },
  ).result();
  expect(response.errorMessage).toContain("Request stopped before sending");
  const captured = readRequestContext(payload, model.api);
  expect(captured).toMatchObject({
    ok: true,
    request: {baselinePrompt: "Base", prompt: "Base\n\nUpdated instructions"},
  });
  if (!captured.ok) return;
  const tools = captured.request.tools.children.map(({label}) => label);
  expect(tools).toContain(first!.name);
  expect(tools).not.toContain(second!.name);
});

test("Google Interactions capture reads the system instruction and function declarations", async () => {
  const model: Model<"google-interactions"> = {
    ...MODEL,
    api: "google-interactions",
    compat: undefined,
  };
  // Pi exports no request builder, so stop its stream at the payload hook.
  let payload: unknown;
  const response = await streamGoogleInteractions(
    model,
    normalizeContext({
      systemPrompt: "Base",
      tools: TOOLS,
      messages: [
        {role: "user", content: "Continue", timestamp: 1},
        {role: "system", content: "Updated instructions", timestamp: 2},
      ],
    }),
    {
      headers: {Authorization: "Bearer fixture"},
      onPayload: (request) => {
        payload = request;
        throw new Error("Request stopped before sending");
      },
    },
  ).result();
  expect(response.errorMessage).toContain("Request stopped before sending");
  expect(readRequestContext(payload, model.api)).toMatchObject({
    ok: true,
    request: {
      baselinePrompt: "Base\n\nUpdated instructions",
      prompt: "Base\n\nUpdated instructions",
      tools: {children: TOOLS.map((tool) => ({label: tool.name}))},
    },
  });
});
