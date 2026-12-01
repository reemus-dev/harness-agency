import {describe, expect, test, vi} from "vitest";
import type {Api, Model} from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {setModelAndThinking} from "./model-thinking.js";

describe("setModelAndThinking", () => {
  test("skips Pi setters when nothing changed", async () => {
    const current = model("anthropic", "claude");
    const setModel = vi.fn(async () => true);
    const setThinkingLevel = vi.fn();

    await setModelAndThinking(
      fakePi({thinking: "medium", setModel, setThinkingLevel}),
      fakeCtx(current),
      {model: model("anthropic", "claude"), thinking: "medium"},
    );

    expect(setModel).not.toHaveBeenCalled();
    expect(setThinkingLevel).not.toHaveBeenCalled();
  });

  test("applies the model before the thinking level", async () => {
    const current = model("anthropic", "claude");
    const target = model("openrouter", "sonnet");
    const calls: string[] = [];
    const setModel = vi.fn(async () => {
      calls.push("model");
      return true;
    });
    const setThinkingLevel = vi.fn(() => {
      calls.push("thinking");
    });

    await setModelAndThinking(
      fakePi({thinking: "medium", setModel, setThinkingLevel}),
      fakeCtx(current),
      {model: target, thinking: "high"},
    );

    expect(setModel).toHaveBeenCalledWith(target);
    expect(setThinkingLevel).toHaveBeenCalledWith("high");
    expect(calls).toStrictEqual(["model", "thinking"]);
  });

  test("warns when Pi rejects the model change", async () => {
    const current = model("anthropic", "claude");
    const target = model("openrouter", "sonnet");
    const notify = vi.fn();

    await setModelAndThinking(
      fakePi({
        thinking: "medium",
        setModel: vi.fn(async () => false),
        setThinkingLevel: vi.fn(),
      }),
      fakeCtx(current, notify),
      {model: target, thinking: "medium"},
    );

    expect(notify).toHaveBeenCalledWith(expect.any(String), "warning");
  });
});

function fakePi(params: {
  thinking: string;
  setModel: ExtensionAPI["setModel"];
  setThinkingLevel: ExtensionAPI["setThinkingLevel"];
}): ExtensionAPI {
  return {
    getThinkingLevel: () => params.thinking,
    setModel: params.setModel,
    setThinkingLevel: params.setThinkingLevel,
  } as unknown as ExtensionAPI;
}

function fakeCtx(activeModel: Model<Api>, notify = vi.fn()): ExtensionContext {
  return {
    model: activeModel,
    ui: {notify},
  } as unknown as ExtensionContext;
}

function model(provider: string, id: string): Model<Api> {
  return {
    id,
    provider,
    name: `${provider}/${id}`,
    api: "test-api",
    baseUrl: "https://example.test",
  } as Model<Api>;
}
