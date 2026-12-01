import path from "node:path";
import {defineCommand} from "citty";
import {formatColumnLines} from "@reemus/harness-agency-core/utils/columns";
import type {ControlActivity} from "../../src/session-control/protocol.js";
import {toSubagentResult} from "../../src/subagent-tool/subagent.js";
import {clip, formatAge, report, tildify, writeJsonLine} from "../output.js";
import {
  findRun,
  listRuns,
  readRunState,
  type RunRecord,
  type RunState,
} from "../runs.js";

const DEFAULT_LIST_LIMIT = 20;
const DEFAULT_ACTIVITY_COUNT = 10;
const ACTIVITY_WIDTH = 100;

export const listCommand = defineCommand({
  meta: {name: "list", description: "List subagents whose tabs are still open"},
  args: {
    cwd: {
      type: "string",
      description: "Only subagents started in this directory",
      valueHint: "dir",
    },
    all: {
      type: "boolean",
      description: "Include subagents whose tabs were closed",
    },
    limit: {
      type: "string",
      description: `Maximum subagents to show with --all (Default: ${DEFAULT_LIST_LIMIT})`,
      valueHint: "count",
    },
    json: {type: "boolean", description: "Print one JSON object per subagent"},
  },
  run: ({args}) =>
    report(async () => {
      const cwd = args.cwd === undefined ? undefined : path.resolve(args.cwd);
      const runs = await listRuns({cwd});
      const selected = args.all
        ? runs.slice(0, parseCount(args.limit, DEFAULT_LIST_LIMIT))
        : runs.filter(({record}) => !record.closedAt);
      const states = await Promise.all(
        selected.map(({record}) => readRunState(record)),
      );

      if (args.json) {
        selected.forEach(({record}, index) => {
          const state = states[index];
          writeJsonLine({
            id: record.id,
            agent: record.agentId,
            invocation: record.invocation,
            state: state && stateLabel(state),
            tab: record.closedAt ? "closed" : "open",
            cwd: record.cwd,
            session: record.sessionPath,
            startedAt: record.startedAt,
            closedAt: record.closedAt,
          });
        });
        return;
      }

      if (selected.length === 0) {
        process.stdout.write(
          args.all ? "No subagents.\n" : "No open subagents.\n",
        );
        return;
      }

      const rows = selected.map(({record}, index) => {
        const state = states[index];
        return [
          record.id,
          record.agentId,
          state ? stateLabel(state) : "",
          record.closedAt ? "closed" : "open",
          formatAge(record.startedAt),
          tildify(record.cwd),
        ];
      });
      const header = ["ID", "AGENT", "STATE", "TAB", "AGE", "CWD"];
      const lines = formatColumnLines([header, ...rows]);
      process.stdout.write(`${lines.join("\n")}\n`);
    }),
});

export const statusCommand = defineCommand({
  meta: {name: "status", description: "Show one subagent's progress in detail"},
  args: {
    id: {type: "positional", description: "Subagent ID", required: true},
    activity: {
      type: "string",
      description: `Recent activity entries to show (Default: ${DEFAULT_ACTIVITY_COUNT})`,
      valueHint: "count",
    },
    json: {type: "boolean", description: "Print the full status as JSON"},
  },
  run: ({args}) =>
    report(async () => {
      const {record} = await findRun(args.id);
      const state = await readRunState(record);
      const status = state.type === "lost" ? undefined : state.status;

      if (args.json) {
        writeJsonLine({record, state: stateLabel(state), status});
        return;
      }

      const runtime = [record.agentId, record.model, record.thinking]
        .filter((part) => part !== undefined && part !== "default")
        .join(" · ");
      const progress = status
        ? [
            plural(status.turns, "turn"),
            plural(status.toolCalls, "tool call"),
            formatAge(record.startedAt),
          ]
        : [formatAge(record.startedAt)];
      const fields = [
        ["ID", `${record.id} (invocation ${record.invocation})`],
        ["Agent", runtime],
        ["State", [stateLabel(state), ...progress].join(" · ")],
      ];

      const error = stateError(state);
      if (error) fields.push(["Error", error]);
      if (state.type === "lost") fields.push(["Stderr", record.stderrLogPath]);

      if (record.piArgs) fields.push(["Pi flags", record.piArgs.join(" ")]);
      fields.push(
        ["Cwd", tildify(record.cwd)],
        ["Session", record.sessionPath],
        [
          "Tab",
          `${formatLaunch(record)} (${record.closedAt ? "closed" : "open"})`,
        ],
      );

      const lines = formatColumnLines(fields, {gap: "  "});
      const count = parseCount(args.activity, DEFAULT_ACTIVITY_COUNT);
      const activity = status?.activity.slice(-count) ?? [];
      if (activity.length > 0) {
        lines.push("", "Recent activity", ...activity.map(formatActivity));
      }

      process.stdout.write(`${lines.join("\n")}\n`);
    }),
});

function formatLaunch({launch}: RunRecord): string {
  switch (launch.kind) {
    case "herdr": {
      return `Herdr ${launch.tabId}`;
    }
    case "rex": {
      return `Rex ${launch.blockId}`;
    }
  }
}

function stateLabel(state: RunState): string {
  switch (state.type) {
    case "running": {
      return "running";
    }
    case "lost": {
      return "lost";
    }
    case "ended": {
      const {endEvent} = state.status;
      if (endEvent.result === "completed") return "completed";
      return endEvent.reason === "agent_aborted" ? "aborted" : "failed";
    }
  }
}

function stateError(state: RunState): string | undefined {
  if (state.type !== "ended") return;
  const result = toSubagentResult(state.status.endEvent);
  if (result.status === "completed") return;
  return result.errorMessage
    ? `${result.reason}: ${result.errorMessage}`
    : result.reason;
}

function formatActivity(entry: ControlActivity): string {
  if (entry.kind === "message") {
    return `  › ${clip(entry.text, ACTIVITY_WIDTH)}`;
  }

  let icon = "…";
  if (entry.isComplete) {
    icon = entry.isError ? "✗" : "✓";
  }
  const args = JSON.stringify(entry.args) ?? "";
  return `  ${icon} ${clip(`${entry.name} ${args}`, ACTIVITY_WIDTH)}`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function parseCount(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;

  const count = Number(value);
  if (!Number.isSafeInteger(count) || count <= 0) {
    throw new TypeError(`Expected a positive integer: ${value}`);
  }
  return count;
}
