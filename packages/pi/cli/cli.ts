#!/usr/bin/env -S tsx

import {
  type ArgsDef,
  type CommandDef,
  defineCommand,
  renderUsage,
  runMain,
  type RunMainOptions,
} from "citty";
import {unindent} from "@reemus/harness-agency-core/utils/text";
import {agentCommand, agentsCommand} from "./cmds/agents.js";
import {listCommand, statusCommand} from "./cmds/list.js";
import {continueCommand, startCommand} from "./cmds/start.js";
import {stopCommand, waitCommand} from "./cmds/wait.js";
import {splitPiArgs} from "./output.js";

const GUIDE = unindent`
  ---

  # GUIDE

  ## Lifecycle

  start → status (optional) → wait. A subagent's tab stays open until wait or
  stop collects it, so a finished subagent stays in list until then. Results
  stay readable after the tab closes: run wait on the same ID again.

  Each subagent is a full Pi session in a multiplexer tab, under the Pi
  permission system. Approval prompts appear in its tab. A caller inside Rex
  starts subagents in Rex, any other caller in Herdr, which must be running.
  wait and stop work from anywhere.

  ## Run several at once

    a=$(pi-agency start explorer "Map how permission grants are persisted")
    b=$(pi-agency start code-reviewer < brief.md)
    pi-agency wait "$a" "$b"

  ## Follow up

    pi-agency continue "$a" "Now trace where grants are revoked"
    pi-agency wait "$a"

  ## Overrides

  Flags after -- on start or continue go to the child's pi command and win
  over the agent's model, thinking, and flags:
    pi-agency start explorer "…" -- --model openai-codex/gpt-6-astra --thinking low

  Env vars set when calling start or continue win over the agent's env for
  the keys the agent declares, e.g. PI_PERMISSION_BASH_MODE=ask pi-agency start …

  ## Read a transcript

  wait and status print the session path. Pass it to pis:
    pis outline <session>
`;

const RECEIPT_OUTPUT = unindent`
  PI FLAGS
    Arguments after -- are appended to the child's pi command after the
    agent's own flags, so they win (e.g. -- --model provider/id --thinking low).
    They are validated with Pi's parser. Flags Agency controls (--session,
    --continue, --resume, --fork, --mode, --print, ...), extra prompt
    arguments, and values Pi would ignore are rejected.

  OUTPUT
    The subagent ID on stdout, once the child's control socket is up, so
    startup failures fail this command. --json prints a receipt instead:
    {"id", "agent", "invocation", "session"}. The child keeps running in its
    tab; collect it with wait or stop.
`;

/** Per-command OUTPUT sections appended to the rendered usage. */
const OUTPUT_HELP = new Map<CommandDef<any>, string>([
  [
    agentsCommand,
    unindent`
      OUTPUT
        One line per agent: "<id>: <description> (N variants)", with long
        descriptions truncated. --json prints {"id", "description",
        "variants"} per line.
    `,
  ],
  [
    agentCommand,
    unindent`
      OUTPUT
        The agent ID and scope, its prompt file path, the full description,
        then its settings (models, variants, tools, env, ...) as YAML. The
        prompt body is not shown. --json prints {"id", "scope", "promptPath",
        "settings"}.
    `,
  ],
  [startCommand, RECEIPT_OUTPUT],
  [continueCommand, RECEIPT_OUTPUT],
  [
    listCommand,
    unindent`
      OUTPUT
        A table of ID, AGENT, STATE, TAB, AGE, and CWD. STATE is running,
        completed, failed, aborted, or lost (gone without a result). --json
        prints one object per subagent, including its session path.
    `,
  ],
  [
    statusCommand,
    unindent`
      OUTPUT
        The ID and invocation, agent and model, state with turn and tool call
        counts, any error, cwd, session path, tab, and recent activity
        (✓ done, ✗ failed, … running, › message). --json prints {"record",
        "state", "status"}.
    `,
  ],
  [
    waitCommand,
    unindent`
      OUTPUT
        One block per subagent, printed as each finishes: a header with the ID,
        agent, invocation, and outcome (completed, failed, or lost), the
        session path, then the response, failure reason, or stderr log path.
        A response over Pi's output limit is saved to response-N.md and its
        path is printed instead. --json prints one object per subagent.

        Exits 0 if all completed, 1 if any failed or was lost, and 124 on
        --timeout. Subagents still running at the timeout keep running.
    `,
  ],
  [
    stopCommand,
    unindent`
      OUTPUT
        One line per subagent: "<id>: stopped", "<id>: stopped (already
        <result>)", or "<id>: already closed". The result stays readable
        with wait.
    `,
  ],
]);

const command = defineCommand({
  meta: {
    name: "pi-agency",
    description:
      "Start and manage Agency subagents as Pi sessions in Rex or Herdr tabs.",
  },
  subCommands: {
    agents: agentsCommand,
    agent: agentCommand,
    start: startCommand,
    continue: continueCommand,
    list: listCommand,
    status: statusCommand,
    wait: waitCommand,
    stop: stopCommand,
  } satisfies Record<string, CommandDef<any>>,
});

const showUsage: NonNullable<RunMainOptions["showUsage"]> = async (
  cmd,
  parent,
): Promise<void> => {
  const usage = await renderUsage(cmd, parent);
  const details = cmd === command ? GUIDE : OUTPUT_HELP.get(cmd);
  process.stdout.write(`${usage}\n${details ? `\n${details}\n` : ""}`);
};

const HELP_FLAGS = new Set(["help", "h"]);
const PI_ARGS_COMMANDS = new Set(["start", "continue"]);

/**
 * Citty ignores unknown options, which would silently drop a mistyped or
 * misplaced flag, such as a Pi flag given before `--`.
 */
function unknownOptions(name: string, argv: readonly string[]): string[] {
  const subCommands: Record<string, CommandDef<any> | undefined> =
    command.subCommands as Record<string, CommandDef<any>>;
  const args = (subCommands[name]?.args ?? {}) as ArgsDef;

  const known = new Set(HELP_FLAGS);
  for (const [option, def] of Object.entries(args)) {
    if (def.type !== "positional") known.add(option);
  }

  return argv
    .filter((arg) => arg.startsWith("-") && arg !== "-")
    .filter((arg) => {
      const option = arg.replace(/^--?(no-)?/u, "").split("=")[0] ?? "";
      return !known.has(option);
    });
}

function validateArgv(cliArgs: readonly string[], piArgs: readonly string[]) {
  const [name = "", ...rest] = cliArgs;
  const acceptsPiArgs = PI_ARGS_COMMANDS.has(name);

  if (piArgs.length > 0 && !acceptsPiArgs) {
    return "Pi flags after -- are only accepted by start and continue";
  }

  const unknown = unknownOptions(name, rest);
  if (unknown.length === 0) return;

  const hint = acceptsPiArgs ? " Pass Pi flags after --." : "";
  return `Unknown option ${unknown.join(", ")} for ${name}.${hint}`;
}

// Everything after `--` belongs to the child's pi command; citty would
// otherwise read those flags as positionals such as PROMPT.
const {cliArgs, piArgs} = splitPiArgs(process.argv.slice(2));
const problem = validateArgv(cliArgs, piArgs);

if (problem) {
  process.stderr.write(`error: ${problem}\n`);
  process.exitCode = 1;
} else {
  await runMain(command, {showUsage, rawArgs: cliArgs});
}
