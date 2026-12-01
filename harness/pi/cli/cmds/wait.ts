import {writeFile} from "node:fs/promises";
import path from "node:path";
import {defineCommand} from "citty";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
} from "@earendil-works/pi-coding-agent";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {toSubagentResult} from "../../src/subagent-tool/subagent.js";
import {report, writeJsonLine} from "../output.js";
import {
  closeRun,
  findRun,
  readRunState,
  requestAbort,
  type Run,
  type RunEnd,
  waitForRunEnd,
} from "../runs.js";

const TIMEOUT_EXIT_CODE = 124;
const STOP_GRACE_MS = 10_000;

const IDS_ARG = {
  type: "positional",
  description: "Subagent IDs",
  required: true,
} as const;

type WaitOutcome = {
  id: string;
  agent: string;
  invocation: number;
  session: string;
} & (
  | {status: "completed"; response?: string; responsePath?: string}
  | {status: "failed"; reason: string; errorMessage?: string}
  | {status: "lost"; stderrLog: string}
);

export const waitCommand = defineCommand({
  meta: {
    name: "wait",
    description:
      "Wait for subagents, print their results, and close their tabs",
  },
  args: {
    ids: IDS_ARG,
    timeout: {
      type: "string",
      description:
        "Stop waiting after this long; subagents keep running (exit 124)",
      valueHint: "seconds",
    },
    json: {type: "boolean", description: "Print one JSON result per subagent"},
  },
  run: ({args}) =>
    report(async () => {
      const ids = [...new Set(args._)];
      const runs = await Promise.all(ids.map((id) => findRun(id)));
      const signal =
        args.timeout === undefined
          ? new AbortController().signal
          : AbortSignal.timeout(parseSeconds(args.timeout) * 1000);

      const settled = await Promise.allSettled(
        runs.map(async (run) => {
          const end = await waitForRunEnd(run.record, signal);
          await closeRun(run);
          const outcome = await toOutcome(run, end);
          printOutcome(outcome, args.json);
          return outcome;
        }),
      );

      const pending: string[] = [];
      settled.forEach((result, index) => {
        const id = ids[index];
        if (result.status === "fulfilled") {
          if (result.value.status !== "completed") process.exitCode = 1;
        } else if (signal.aborted) {
          if (id) pending.push(id);
        } else {
          process.stderr.write(
            `error: ${id}: ${errorMessage(result.reason)}\n`,
          );
          process.exitCode = 1;
        }
      });

      if (pending.length > 0) {
        process.stderr.write(`Timed out waiting for: ${pending.join(" ")}\n`);
        process.exitCode = TIMEOUT_EXIT_CODE;
      }
    }),
});

export const stopCommand = defineCommand({
  meta: {name: "stop", description: "Abort subagents and close their tabs"},
  args: {ids: IDS_ARG},
  run: ({args}) =>
    report(async () => {
      const ids = [...new Set(args._)];
      const runs = await Promise.all(ids.map((id) => findRun(id)));

      const settled = await Promise.allSettled(
        runs.map(async (run) => {
          const label = await stopRun(run);
          process.stdout.write(`${run.record.id}: ${label}\n`);
        }),
      );

      settled.forEach((result, index) => {
        if (result.status === "fulfilled") return;
        process.stderr.write(
          `error: ${ids[index]}: ${errorMessage(result.reason)}\n`,
        );
        process.exitCode = 1;
      });
    }),
});

/** Aborts a running child, waits briefly for it to settle, then closes it. */
async function stopRun(run: Run): Promise<string> {
  if (run.record.closedAt) return "already closed";

  const state = await readRunState(run.record);
  let end: RunEnd = state.type === "running" ? {type: "lost"} : state;

  if (state.type === "running" && (await requestAbort(run.record))) {
    end = await waitForRunEnd(
      run.record,
      AbortSignal.timeout(STOP_GRACE_MS),
    ).catch((): RunEnd => ({type: "lost"}));
  }

  await closeRun(run);

  if (end.type === "lost") return "stopped";
  const {endEvent} = end.status;
  return endEvent.reason === "agent_aborted"
    ? "stopped"
    : `stopped (already ${endEvent.result})`;
}

async function toOutcome(run: Run, end: RunEnd): Promise<WaitOutcome> {
  const {record} = run;
  const base = {
    id: record.id,
    agent: record.agentId,
    invocation: record.invocation,
    session: record.sessionPath,
  };

  if (end.type === "lost") {
    return {...base, status: "lost", stderrLog: record.stderrLogPath};
  }

  const result = toSubagentResult(end.status.endEvent);
  if (result.status === "failed") {
    return {
      ...base,
      status: "failed",
      reason: result.reason,
      errorMessage: result.errorMessage,
    };
  }

  const response =
    result.resultText?.trim() || "Subagent completed without a response";
  if (!isTooLarge(response)) {
    return {...base, status: "completed", response};
  }

  const responsePath = path.join(run.dir, `response-${record.invocation}.md`);
  await writeFile(responsePath, response, "utf8");
  return {...base, status: "completed", responsePath};
}

function isTooLarge(text: string): boolean {
  return (
    text.split("\n").length > DEFAULT_MAX_LINES ||
    Buffer.byteLength(text, "utf8") > DEFAULT_MAX_BYTES
  );
}

function printOutcome(outcome: WaitOutcome, json: boolean | undefined) {
  if (json) {
    writeJsonLine(outcome);
    return;
  }

  const lines = [
    `## ${outcome.id} ${outcome.agent} (invocation ${outcome.invocation}): ${outcome.status}`,
    `Session: ${outcome.session}`,
    "",
  ];

  switch (outcome.status) {
    case "completed": {
      lines.push(
        outcome.response ??
          `Response too large to print. Read it here: ${outcome.responsePath}`,
      );
      break;
    }
    case "failed": {
      lines.push(
        `Reason: ${outcome.reason}`,
        ...(outcome.errorMessage ? [outcome.errorMessage] : []),
      );
      break;
    }
    case "lost": {
      lines.push(
        "The subagent exited without reporting a result.",
        `Stderr log: ${outcome.stderrLog}`,
      );
      break;
    }
  }

  process.stdout.write(`${lines.join("\n")}\n\n`);
}

function parseSeconds(value: string): number {
  const seconds = Number(value);
  if (value.trim() === "" || !Number.isFinite(seconds) || seconds <= 0) {
    throw new TypeError(
      `Timeout must be a positive number of seconds: ${value}`,
    );
  }
  return seconds;
}
