import {type ExecException, execFile} from "node:child_process";
import {createConnection} from "node:net";
import {z} from "zod";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {unindent} from "@reemus/harness-agency-core/utils/text";
import {type PaneExitSubscription, subscribeToPaneExits} from "./pane-exits.js";

const API_TIMEOUT_MS = 10_000;

const WorkspaceInfoSchema = z.looseObject({
  workspace_id: z.string(),
  label: z.string(),
});
const WorkspaceListResultSchema = z.looseObject({
  result: z.object({
    type: z.literal("workspace_list"),
    workspaces: z.array(WorkspaceInfoSchema),
  }),
});
const WorkspaceCreateResultSchema = z.looseObject({
  result: z.object({
    type: z.literal("workspace_created"),
    root_pane: z.looseObject({pane_id: z.string()}),
    tab: z.looseObject({tab_id: z.string()}),
    workspace: z.looseObject({workspace_id: z.string()}),
  }),
});
const LayoutApplyResultSchema = z.looseObject({
  result: z.object({
    type: z.literal("layout_apply"),
    layout: z.looseObject({
      tab_id: z.string(),
      root: z.looseObject({
        type: z.literal("pane"),
        pane_id: z.string(),
      }),
    }),
  }),
});
const TabListResultSchema = z.looseObject({
  result: z.object({
    type: z.literal("tab_list"),
    tabs: z.array(
      z.looseObject({
        tab_id: z.string(),
        label: z.string(),
      }),
    ),
  }),
});
const HerdrStatusSchema = z.looseObject({
  running: z.boolean(),
  compatible: z.boolean().nullable(),
  socket: z.string().min(1),
});
type HerdrWorkspace = {
  id: string;
  label: string;
};

type HerdrTab = {
  id: string;
  label: string;
};

type HerdrRequestOptions = {
  timeoutMs?: number;
};

type ApplyLayoutInput = {
  workspaceId: string;
  tabLabel: string;
  cwd: string;
  command: string[];
};

type SubagentTab = {
  tabId: string;
  paneId: string;
};

export type HerdrClient = {
  listWorkspaces(): Promise<HerdrWorkspace[]>;
  createWorkspace(input: {
    cwd: string;
    label: string;
  }): Promise<{workspaceId: string; tabId: string}>;
  renameTab(tabId: string, label: string): Promise<void>;
  listTabs(
    workspaceId: string,
    options?: HerdrRequestOptions,
  ): Promise<HerdrTab[]>;
  closeTab(tabId: string, options?: HerdrRequestOptions): Promise<void>;
  applyLayout(input: ApplyLayoutInput): Promise<SubagentTab>;
  subscribeToPaneExits(): Promise<PaneExitSubscription>;
};

/** Creates a typed client for the Herdr CLI and socket API. */
export function createHerdrClient(): HerdrClient {
  let socketPath: Promise<string> | undefined;
  const resolveSocketPath = () => (socketPath ??= resolveHerdrSocketPath());

  return {
    async listWorkspaces() {
      const {workspaces} = parseHerdrResult(
        await runHerdrCommand(["workspace", "list"]),
        WorkspaceListResultSchema,
        "workspace list",
      );
      return workspaces.map((workspace) => ({
        id: workspace.workspace_id,
        label: workspace.label,
      }));
    },

    async createWorkspace(input) {
      const {workspace, tab} = parseHerdrResult(
        await runHerdrCommand([
          "workspace",
          "create",
          "--cwd",
          input.cwd,
          "--label",
          input.label,
          "--no-focus",
        ]),
        WorkspaceCreateResultSchema,
        "workspace create",
      );
      return {workspaceId: workspace.workspace_id, tabId: tab.tab_id};
    },

    async renameTab(tabId, label) {
      await runHerdrCommand(["tab", "rename", tabId, label]);
    },

    async listTabs(workspaceId, options) {
      const {tabs} = parseHerdrResult(
        await runHerdrCommand(
          ["tab", "list", "--workspace", workspaceId],
          options?.timeoutMs,
        ),
        TabListResultSchema,
        "tab list",
      );
      return tabs.map((tab) => ({id: tab.tab_id, label: tab.label}));
    },

    async closeTab(tabId, options) {
      await runHerdrCommand(["tab", "close", tabId], options?.timeoutMs);
    },

    async applyLayout(input) {
      const {layout} = parseHerdrResult(
        await requestHerdrApi(await resolveSocketPath(), {
          id: "agency:layout:apply",
          method: "layout.apply",
          params: {
            workspace_id: input.workspaceId,
            tab_label: input.tabLabel,
            focus: false,
            root: {
              type: "pane",
              cwd: input.cwd,
              command: input.command,
            },
          },
        }),
        LayoutApplyResultSchema,
        "layout apply",
      );
      return {tabId: layout.tab_id, paneId: layout.root.pane_id};
    },

    async subscribeToPaneExits() {
      return subscribeToPaneExits(await resolveSocketPath());
    },
  };
}

type ExecResult = {
  stdout: string;
  stderr: string;
  error: ExecException | null;
};

type HerdrApiRequest = {
  id: string;
  method: string;
  params: unknown;
};

async function requestHerdrApi(
  socketPath: string,
  request: HerdrApiRequest,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let response = "";
    let settled = false;
    const socket = createConnection(socketPath);
    const finish = (result: {value: string} | {error: Error}) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      if ("value" in result) {
        resolve(result.value);
      } else {
        reject(result.error);
      }
    };

    socket.setEncoding("utf8");
    socket.setTimeout(API_TIMEOUT_MS);
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: string) => {
      response += chunk;
      const newlineIndex = response.indexOf("\n");
      if (newlineIndex !== -1) {
        finish({value: response.slice(0, newlineIndex)});
      }
    });
    socket.on("timeout", () =>
      finish({
        error: new Error(
          `Herdr API request timed out after ${API_TIMEOUT_MS}ms`,
        ),
      }),
    );
    socket.on("error", (cause) =>
      finish({error: new Error("Herdr API socket error", {cause})}),
    );
    socket.on("end", () =>
      finish({error: new Error("Herdr API socket closed without a response")}),
    );
  });
}

async function resolveHerdrSocketPath(): Promise<string> {
  const inherited = process.env.HERDR_SOCKET_PATH;
  if (inherited) {
    return inherited;
  }

  const stdout = await runHerdrCommand(["status", "server", "--json"]);
  let payload: unknown;
  try {
    payload = JSON.parse(stdout);
  } catch (cause) {
    throw new SyntaxError(
      `Invalid Herdr status JSON response: ${errorMessage(cause)}`,
      {cause},
    );
  }

  const status = HerdrStatusSchema.parse(payload);
  if (!status.running) {
    throw new Error("Herdr server is not running");
  }
  if (status.compatible === false) {
    throw new Error("Herdr CLI and server protocols are incompatible");
  }
  return status.socket;
}

async function runHerdrCommand(
  argv: string[],
  timeoutMs?: number,
): Promise<string> {
  const {
    stdout,
    stderr,
    error: cause,
  }: ExecResult = await new Promise((resolve) => {
    const options =
      timeoutMs === undefined
        ? {encoding: "utf8" as const}
        : {encoding: "utf8" as const, timeout: timeoutMs};
    execFile("herdr", argv, options, (error, out, err) =>
      resolve({error, stdout: out, stderr: err}),
    );
  });

  if (!cause) {
    return stdout.trim();
  }

  if (cause.code === "ENOENT") {
    throw new Error(
      "Herdr CLI not found on PATH — install it from https://herdr.dev to launch subagents.",
      {cause},
    );
  }

  if (cause.code === "EACCES") {
    throw new Error(
      "Herdr CLI is not executable (EACCES) — check permissions on the herdr binary.",
      {cause},
    );
  }

  const cmd = ["herdr", ...argv].join(" ");
  const message = unindent`
    Herdr error (code=${cause.code}) while running ${cmd}: ${errorMessage(cause)}
    Stdout: ${stdout.trim() || "<empty>"}
    Stderr: ${stderr.trim() || "<empty>"}
  `;

  throw new Error(message, {cause});
}

function parseHerdrResult<T>(
  stdout: string,
  schema: z.ZodType<{result: T}>,
  commandName: string,
): T {
  try {
    const payload = JSON.parse(stdout);
    return schema.parse(payload).result;
  } catch (cause) {
    if (cause instanceof z.ZodError) {
      throw new TypeError(
        `Invalid Herdr ${commandName} response:\n\n${z.prettifyError(cause)}`,
        {cause},
      );
    }
    throw new SyntaxError(
      `Invalid Herdr ${commandName} JSON response: ${errorMessage(cause)}`,
      {cause},
    );
  }
}
