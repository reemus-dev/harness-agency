import {expect, test, vi} from "vitest";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";
import {stripTerminalSequences, visibleWidth} from "@earendil-works/pi-tui";
import {type AgentSettings, PiAgentSettingsSchema} from "../../config.js";
import type {AgentRuntime} from "../runtime.js";
import {RESOURCES_COMMAND_NAME} from "./names.js";
import {registerResourcesCommand} from "./resources.js";

function tool(
  name: string,
  exposure: ToolInfo["exposure"],
  namespace?: string,
  sourcePath?: string,
): ToolInfo {
  return {
    name,
    exposure,
    description: name,
    parameters: {type: "object", properties: {}},
    promptGuidelines: [],
    namespace: namespace ? {name: namespace} : undefined,
    sourceInfo: {
      path: sourcePath ?? `/tools/${name}`,
      source: sourcePath ? "local" : "builtin",
      scope: "user",
      origin: "top-level",
    },
  };
}

const TOOLS = [
  tool("mcp__zeta__write", "deferred", "mcp-zeta"),
  tool("read", "direct"),
  tool("mcp__alpha__search", "codemode", "mcp-alpha"),
  tool("codemode", "model-only"),
  tool("bash", "direct"),
  tool("ask_user", "model-only"),
  tool("hidden_tool", "hidden"),
  tool("tool_search", "model-only"),
  tool("mcp__alpha__read", "codemode", "mcp-alpha"),
  tool("web_fetch", "deferred"),
  tool("mcp__zeta__read", "deferred", "mcp-zeta"),
  tool("other_search", "codemode", "mcp-alpha", "/extensions/other.ts"),
];
const ACTIVE = [
  "read",
  "codemode",
  "ask_user",
  "mcp__alpha__read",
  "mcp__zeta__read",
];
const BORDER = /[│┌┬┐├┼┤└┴┘]/u;

function bold(text: string) {
  return `\u001B[1m${text}\u001B[22m`;
}

async function report({
  tools = TOOLS,
  active = ACTIVE,
  selection,
  columns = 80,
}: {
  tools?: ToolInfo[];
  active?: string[];
  selection?: AgentSettings["tools"];
  columns?: number;
} = {}) {
  const registerCommand = vi.fn<ExtensionAPI["registerCommand"]>();
  const notify = vi.fn<ExtensionCommandContext["ui"]["notify"]>();
  const fg = vi.fn((color: string, text: string) => {
    let code = 37;
    if (color === "borderMuted") {
      code = 90;
    } else if (color === "accent") {
      code = 36;
    }
    return `\u001B[${code}m${text}\u001B[39m`;
  });
  // Only the API surfaces consumed by the report are needed for this fixture.
  const pi = {
    registerCommand,
    getAllTools: () => tools,
    getActiveTools: () => active,
    getCommands: () => [],
  } as unknown as ExtensionAPI;
  const ctx = {
    cwd: "/project",
    getSystemPromptOptions: () => ({}),
    ui: {notify, theme: {fg, bold}},
  } as unknown as ExtensionCommandContext;
  const runtime = {
    agents: [],
    disabledAgents: [],
    getActiveAgent: () => ({
      settings: {
        mode: "primary",
        metadata: {},
        ...PiAgentSettingsSchema.parse({
          models: [{model: "default", thinking: "default"}],
          tools: selection,
        }),
      } satisfies AgentSettings,
    }),
  } as unknown as AgentRuntime;

  const previousColumns = Object.getOwnPropertyDescriptor(
    process.stdout,
    "columns",
  );
  Object.defineProperty(process.stdout, "columns", {
    configurable: true,
    value: columns,
  });
  try {
    registerResourcesCommand(pi, () => runtime, {lastTurn: undefined});
    expect(registerCommand).toHaveBeenCalledWith(
      RESOURCES_COMMAND_NAME,
      expect.objectContaining({handler: expect.any(Function)}),
    );
    const command = registerCommand.mock.calls[0]?.[1];
    expect(command).toBeDefined();
    await command!.handler("", ctx);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.any(String), "info");
    const message = notify.mock.calls[0]![0];
    const lines = message.split("\n");
    const start = lines.findIndex((line) =>
      stripTerminalSequences(line).includes("  Tools"),
    );
    const end = lines.findIndex((line) =>
      stripTerminalSequences(line).includes("  Skills"),
    );
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const section = lines.slice(start, end);
    return {
      section,
      plain: section.map(stripTerminalSequences).join("\n"),
      fg,
    };
  } finally {
    if (previousColumns) {
      Object.defineProperty(process.stdout, "columns", previousColumns);
    } else {
      Reflect.deleteProperty(process.stdout, "columns");
    }
  }
}

function cells(line: string): string[] {
  return stripTerminalSequences(line)
    .split("│")
    .slice(1, -1)
    .map((cell) => cell.trim());
}

test("reports activity, exposure, script reachability and exclusions in themed source/namespace groups", async () => {
  const {section, plain, fg} = await report({
    selection: {include: ["bash"], exclude: ["read", "ba*", "mcp__zeta__*"]},
  });
  expect(plain).toContain("12 registered · 5 active · 7 inactive");
  expect(plain).toContain("Code mode: active · Tool search: inactive");
  expect(plain.indexOf("Code mode:")).toBeLessThan(plain.indexOf("┌"));
  const rows = section.map(cells);
  expect(rows).toContainEqual(["Tool", "Active", "Exposure", "Scripts"]);
  for (const row of [
    ["read ⊘", "yes", "direct", "yes"],
    ["bash ⊘", "no", "direct", "no"],
    ["codemode", "yes", "model-only", "no"],
    ["tool_search", "no", "model-only", "no"],
    ["ask_user", "yes", "model-only", "no"],
    ["hidden_tool", "no", "hidden", "no"],
    ["web_fetch", "no", "deferred", "yes"],
    ["mcp__alpha__read", "yes", "codemode", "yes"],
    ["mcp__alpha__search", "no", "codemode", "yes"],
    ["mcp__zeta__read ⊘", "yes", "deferred", "yes"],
    ["mcp__zeta__write ⊘", "no", "deferred", "yes"],
    ["other_search", "no", "codemode", "yes"],
  ]) {
    expect(rows).toContainEqual(row);
  }

  const builtin = rows.findIndex((row) => row[0] === "Built-in");
  const other = rows.findIndex((row) => row[0] === "/extensions/other.ts");
  expect(builtin).toBeGreaterThanOrEqual(0);
  expect(other).toBeGreaterThanOrEqual(0);
  const grouped = rows
    .slice(builtin, other > builtin ? other : undefined)
    .filter((row) => row.length > 0);
  expect(grouped.map((row) => row[0])).toEqual([
    "Built-in",
    "ask_user",
    "bash ⊘",
    "codemode",
    "hidden_tool",
    "read ⊘",
    "tool_search",
    "web_fetch",
    "Namespace: mcp-alpha",
    "mcp__alpha__read",
    "mcp__alpha__search",
    "Namespace: mcp-zeta",
    "mcp__zeta__read ⊘",
    "mcp__zeta__write ⊘",
  ]);
  expect(
    rows
      .slice(other, builtin > other ? builtin : undefined)
      .filter((row) => row.length > 0)
      .map((row) => row[0]),
  ).toEqual(["/extensions/other.ts", "Namespace: mcp-alpha", "other_search"]);
  for (const label of ["Built-in", "/extensions/other.ts"]) {
    expect(rows).toContainEqual([label]);
    expect(fg.mock.calls).toContainEqual(["accent", bold(label)]);
  }
  for (const label of [
    "Tool",
    "Active",
    "Exposure",
    "Scripts",
    "  Namespace: mcp-alpha",
    "  Namespace: mcp-zeta",
  ]) {
    expect(fg).toHaveBeenCalledWith("text", bold(label));
  }
  expect(
    rows
      .filter((row) => row[0]?.startsWith("Namespace:"))
      .toSorted((a, b) => {
        const left = a.join(",");
        const right = b.join(",");
        if (left < right) return -1;
        return left > right ? 1 : 0;
      }),
  ).toEqual([
    ["Namespace: mcp-alpha"],
    ["Namespace: mcp-alpha"],
    ["Namespace: mcp-zeta"],
  ]);
  const borderCalls = fg.mock.calls.filter(([, text]) => BORDER.test(text));
  expect(borderCalls.length).toBeGreaterThan(0);
  expect(borderCalls.every(([color]) => color === "borderMuted")).toBe(true);
});

test.each([
  {
    tools: [tool("codemode", "model-only"), tool("tool_search", "model-only")],
    active: ["tool_search"],
    status: "Code mode: inactive · Tool search: active",
  },
  {
    tools: [tool("codemode", "hidden")],
    active: [],
    status: "Code mode: unavailable · Tool search: unavailable",
  },
  {
    tools: [tool("tool_search", "hidden")],
    active: [],
    status: "Code mode: unavailable · Tool search: unavailable",
  },
  {
    tools: [],
    active: [],
    status: "Code mode: unavailable · Tool search: unavailable",
  },
])(
  "reports infrastructure availability: $status",
  async ({tools, active, status}) => {
    const {plain} = await report({tools, active});
    expect(plain).toContain(status);
    expect(plain).toContain(
      `${tools.length} registered · ${active.length} active · ${tools.length - active.length} inactive`,
    );
    if (tools.length === 0) {
      expect(plain).toContain("(none)");
      expect(plain).not.toMatch(BORDER);
    }
  },
);

test.each([
  {columns: 40, layout: "cards"},
  {columns: 80, layout: "table"},
  {columns: 120, layout: "table"},
  {columns: 9, layout: "plain"},
])(
  "preserves ANSI/wide tool names and all states at terminal width $columns",
  async ({columns, layout}) => {
    const name = `\u001B[35m工具_${"abcdefgh".repeat(18)}\u001B[39m`;
    const {section, plain} = await report({
      tools: [tool(name, "deferred")],
      active: [name],
      columns,
    });
    const width = Math.min(100, columns - 4);
    const bordered = section.filter((line) =>
      BORDER.test(stripTerminalSequences(line)),
    );
    if (layout === "plain") {
      expect(bordered).toHaveLength(0);
      const content = plain.replaceAll(/\s/gu, "");
      expect(content).toContain(stripTerminalSequences(name));
      expect(content).toContain("Active:yes");
      expect(content).toContain("Exposure:deferred");
      expect(content).toContain("Scripts:yes");
      return;
    }
    expect(bordered.length).toBeGreaterThan(0);
    for (const line of bordered) expect(visibleWidth(line)).toBe(width);
    const rows = bordered.map(cells);
    if (layout === "table") {
      expect(rows).toContainEqual(["Tool", "Active", "Exposure", "Scripts"]);
      const toolRows = rows.filter(
        (row) => row.length === 4 && row[0] !== "Tool",
      );
      expect(toolRows.map((row) => row[0]).join("")).toBe(
        stripTerminalSequences(name),
      );
      expect(toolRows[0]?.slice(1)).toEqual(["yes", "deferred", "yes"]);
    } else {
      const content = rows.flat().join("").replaceAll(/\s/gu, "");
      expect(content).toContain(stripTerminalSequences(name));
      expect(content).toContain("Active:yes");
      expect(content).toContain("Exposure:deferred");
      expect(content).toContain("Scripts:yes");
    }
  },
);
