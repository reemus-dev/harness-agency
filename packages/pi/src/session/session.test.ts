import {describe, expect, test} from "vitest";
import type {
  CustomEntry,
  ExtensionAPI,
  ExtensionContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
  appendAgentSelectionEntry,
  readAgentSelectionEntry,
} from "./persistence.js";

describe("agency active-agent selection persistence", () => {
  test("round trips explicit agent and Default Pi selections with last write winning", () => {
    const fakes = createSessionFakes();

    expect(readAgentSelectionEntry(fakes.ctx)).toBeUndefined();

    appendAgentSelectionEntry(fakes.pi, "planner");
    expect(readAgentSelectionEntry(fakes.ctx)).toEqual({agentId: "planner"});

    appendAgentSelectionEntry(fakes.pi, null);
    expect(readAgentSelectionEntry(fakes.ctx)).toEqual({agentId: null});
  });

  test("skips malformed selection entries and uses the older valid selection", () => {
    const fakes = createSessionFakes();

    appendAgentSelectionEntry(fakes.pi, "planner");
    fakes.appendMalformedLikeLastEntry();

    expect(readAgentSelectionEntry(fakes.ctx)).toEqual({agentId: "planner"});
  });
});

type SessionFakes = {
  pi: ExtensionAPI;
  ctx: ExtensionContext;
  branch: SessionEntry[];
  appendMalformedLikeLastEntry: () => void;
};

function createSessionFakes(): SessionFakes {
  let nextId = 1;
  const branch: SessionEntry[] = [];

  const ctx = {
    sessionManager: {
      getBranch: () => [...branch],
    },
  } as unknown as ExtensionContext;

  const pi = {
    appendEntry: (customType: string, data?: unknown) => {
      branch.push(customEntry(nextId++, customType, data));
    },
  } as unknown as ExtensionAPI;

  return {
    pi,
    ctx,
    branch,
    appendMalformedLikeLastEntry: () => {
      const last = branch.at(-1);
      if (last?.type !== "custom") {
        throw new TypeError("Expected a custom entry before appending garbage");
      }
      branch.push(customEntry(nextId++, last.customType, {v: 999}));
    },
  };
}

function customEntry<T>(
  id: number,
  customType: string,
  data: T | undefined,
): CustomEntry<T> {
  return {
    type: "custom",
    id: String(id),
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    customType,
    data,
  };
}
