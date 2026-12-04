import path from "node:path";
import {defineCommand} from "citty";
import {globalAgencyDir} from "@reemus/harness-agency-core";
import {createFileSlotLimiter} from "@reemus/harness-agency-core/utils/concurrency";
import {unindent} from "@reemus/harness-agency-core/utils/text";
import type {Agent, AgentModelTarget} from "../../src/config.js";
import {agencyLocksDirectory} from "../../src/constants.js";
import {selectLauncher} from "../../src/launchers/registry.js";
import {subagentAgency} from "../../src/package-dir.js";
import {allocateModelTarget} from "../../src/subagent-tool/model-pool.js";
import {Subagent} from "../../src/subagent-tool/subagent.js";
import {readPrompt, report, splitPiArgs, writeJsonLine} from "../output.js";
import {piPreflight, type Preflight} from "../pi-preflight.js";
import {CLI_GROUP, findRun, type RunRecord, writeRunRecord} from "../runs.js";
import {loadSubagent} from "./agents.js";

const PROMPT_ARG = {
  type: "positional",
  description: "Task for the subagent. Omit it, or pass -, to read stdin",
  required: false,
} as const;

const JSON_ARG = {
  type: "boolean",
  description: "Print the full receipt as JSON",
} as const;

export const startCommand = defineCommand({
  meta: {
    name: "start",
    description: "Start a subagent in a multiplexer tab and print its ID",
  },
  args: {
    agent: {
      type: "positional",
      description: "Agent ID from pi-agency agents",
      required: true,
    },
    prompt: PROMPT_ARG,
    cwd: {
      type: "string",
      description:
        "Working directory for the subagent (Default: current directory)",
      valueHint: "dir",
    },
    variant: {
      type: "string",
      description: "Model variant from the agent's catalog",
      valueHint: "name",
    },
    name: {
      type: "string",
      description: "Tab label (Default: agent ID)",
      valueHint: "name",
    },
    json: JSON_ARG,
  },
  run: ({args}) =>
    report(async () => {
      const cwd = path.resolve(args.cwd ?? ".");
      const {piArgs} = splitPiArgs(process.argv.slice(2));
      const {agent, projectTrusted, piAgentDir} = await loadSubagent(
        cwd,
        args.agent,
        piArgs,
      );

      const models = selectModelPool(agent, args.variant);
      // Validate before the pool advances its round-robin cursor.
      const preflight = await preflightFor(cwd, agent, piArgs, projectTrusted);
      const prompt = await readPrompt(args.prompt);

      const modelTarget = await allocateModelTarget({
        agentPath: agent.path,
        models,
        agencyDir: globalAgencyDir(),
        variant: args.variant,
      });

      const record = await launch({
        cwd,
        agent,
        prompt,
        name: args.name ?? agent.id,
        variant: args.variant,
        modelTarget,
        piArgs,
        preflight,
        projectTrusted,
        piAgentDir,
        model: preflight.model ?? modelTarget.model,
        thinking: preflight.thinking ?? modelTarget.thinking,
      });
      printReceipt(record, args.json);
    }),
});

export const continueCommand = defineCommand({
  meta: {
    name: "continue",
    description: "Send a follow-up prompt to a finished subagent",
  },
  args: {
    id: {
      type: "positional",
      description: "Subagent ID from a start receipt",
      required: true,
    },
    prompt: PROMPT_ARG,
    json: JSON_ARG,
  },
  run: ({args}) =>
    report(async () => {
      const {record: found} = await findRun(args.id);
      const {piArgs} = splitPiArgs(process.argv.slice(2));
      const {agent, projectTrusted, piAgentDir} = await loadSubagent(
        found.cwd,
        found.agentId,
        piArgs,
      );

      const preflight = await preflightFor(
        found.cwd,
        agent,
        piArgs,
        projectTrusted,
      );
      const prompt = await readPrompt(args.prompt);

      // Two continues of one ID would both pass the collected check and
      // launch two children on the same session file.
      const limiter = createFileSlotLimiter({
        name: `continue-${found.id}`,
        slots: 1,
        rootDir: await agencyLocksDirectory(),
      });

      const next = await limiter.run({}, async () => {
        const {record} = await findRun(found.id);
        if (!record.closedAt) {
          throw new Error(unindent`
            Subagent ${record.id} has not been collected.
            Run \`pi-agency wait ${record.id}\` (or \`stop\`) before continuing it.
          `);
        }

        // The session keeps its model unless Pi flags change it; the pool
        // only applies to new runs.
        return launch({
          cwd: record.cwd,
          agent,
          prompt,
          name: record.name,
          continuationId: record.id,
          variant: record.variant,
          piArgs,
          preflight,
          projectTrusted,
          piAgentDir,
          model: preflight.model ?? record.model,
          thinking: preflight.thinking ?? record.thinking,
        });
      });
      printReceipt(next, args.json);
    }),
});

/** Mirrors the subagent tool's variant selection. */
function selectModelPool(
  agent: Agent,
  variant: string | undefined,
): readonly AgentModelTarget[] {
  if (variant === undefined) return agent.settings.models;

  const {variants} = agent.settings;
  const selected = Object.hasOwn(variants, variant)
    ? variants[variant]
    : undefined;
  if (selected) return selected.models;

  const available = Object.keys(variants).join(", ");
  throw new Error(
    `Variant "${variant}" not found for agent "${agent.id}". Available variants: ${available || "none"}`,
  );
}

function preflightFor(
  cwd: string,
  agent: Agent,
  piArgs: readonly string[],
  projectTrusted: boolean,
) {
  return piPreflight({
    cwd,
    ...subagentAgency(),
    selection: agent.settings.extensions,
    flags: agent.settings.flags,
    piArgs: [...piArgs],
    projectTrusted,
  });
}

type LaunchParams = {
  cwd: string;
  agent: Agent;
  prompt: string;
  name: string;
  continuationId?: string;
  variant?: string;
  modelTarget?: AgentModelTarget;
  piArgs: readonly string[];
  preflight: Preflight;
  projectTrusted: boolean;
  piAgentDir: string;
  model?: string;
  thinking?: string;
};

/**
 * Launches the child, records the invocation, and detaches so the child keeps
 * running after this process exits. Interrupting startup aborts it and closes
 * the tab.
 */
async function launch(params: LaunchParams): Promise<RunRecord> {
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const child = await Subagent.create({
      cwd: params.cwd,
      agent: params.agent,
      prompt: params.prompt,
      name: params.name,
      continuationId: params.continuationId,
      variant: params.variant,
      modelTarget: params.modelTarget,
      extensions: params.preflight.extensions,
      projectTrusted: params.projectTrusted,
      agencyDir: globalAgencyDir(),
      piAgentDir: params.piAgentDir,
      group: CLI_GROUP,
      callerEnv: process.env,
      piArgs: params.piArgs,
      launcher: selectLauncher(),
      signal: controller.signal,
    });
    const {details} = child;

    const record: RunRecord = {
      v: 2,
      id: details.continuationId,
      invocation: details.invocation,
      agentId: params.agent.id,
      name: params.name,
      cwd: params.cwd,
      variant: params.variant,
      model: params.model,
      thinking: params.thinking,
      piArgs: params.piArgs.length > 0 ? [...params.piArgs] : undefined,
      sessionPath: details.sessionPath,
      controlSocketPath: details.controlSocketPath,
      stderrLogPath: details.stderrLogPath,
      endFilePath: details.endFilePath,
      launch: child.launch,
      startedAt: new Date().toISOString(),
    };

    // An interrupt after launch must not report a child it tears down.
    let published = false;
    try {
      await writeRunRecord(details.dir, record);
      published = true;
      controller.signal.throwIfAborted();
    } catch (cause) {
      await child.stop();
      if (published) {
        const closedAt = new Date().toISOString();
        await writeRunRecord(details.dir, {...record, closedAt}).catch(
          () => {},
        );
      }
      throw cause;
    }

    child.detach();
    return record;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

function printReceipt(record: RunRecord, json: boolean | undefined) {
  if (!json) {
    process.stdout.write(`${record.id}\n`);
    return;
  }

  writeJsonLine({
    id: record.id,
    agent: record.agentId,
    invocation: record.invocation,
    session: record.sessionPath,
  });
}
