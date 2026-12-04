#!/usr/bin/env node

import {
  type ArgsDef,
  type CommandDef,
  defineCommand,
  renderUsage,
  runMain,
  type RunMainOptions,
} from "citty";
import {unindent} from "@reemus/harness-agency-core/utils/text";
import {AGENCY_VERSION} from "../src/constants.js";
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

  Each subagent is a full Pi session in a multiplexer tab, with the extensions
  its agent selects. Their prompts, such as a permission extension's approvals,
  appear in its tab. A caller inside Rex starts subagents in Rex, any other
  caller in Herdr, which must be running. wait and stop work from anywhere.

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
  the keys the agent declares, e.g. MY_EXT_PERMISSION_MODE=ask pi-agency start …

  ## Read a transcript

  wait and status print the session path, a Pi session file in JSONL.
`;

const RECEIPT_OUTPUT = unindent`
  PI FLAGS
    Arguments after -- are appended to the child's pi command after the
    agent's own flags, so they win (e.g. -- --model provider/id --thinking low).
    They are validated with Pi's parser. Flags Agency controls (--session,
    --continue, --resume, --fork, --mode, --print, --agent-dir, ...), extra
    prompt arguments, and values Pi would ignore are rejected.

  PROJECT TRUST
    The project's .agents/agency is read only when Pi trusts the project. Put
    --approve or --no-approve after -- to decide it for this launch. Otherwise
    a decision saved by /trust in Pi, then defaultProjectTrust, applies.

  OUTPUT
    The subagent ID on stdout, once the child has begun its task. A child that
    cannot begin it fails this command and closes its tab. --json prints a
    receipt instead:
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
    version: AGENCY_VERSION,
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
const HELP_ARGS = new Set(["--help", "-h"]);
const ROOT_VERSION_FLAGS = new Set(["--version", "-v"]);
const PI_ARGS_COMMANDS = new Set(["start", "continue"]);
/** Commands whose one positional takes any number of values. */
const VARIADIC_COMMANDS = new Set(["wait", "stop"]);
/** Exit code for a command line the CLI rejects, as distinct from a failure. */
const USAGE_EXIT_CODE = 2;

type CommandArgs = {
  valueOptions: Set<string>;
  flags: Set<string>;
  requiredPositionals: string[];
  maxPositionals: number;
};

const SUB_COMMANDS = command.subCommands as Record<string, CommandDef<any>>;

function commandArgs(name: string): CommandArgs {
  const args = Object.entries((SUB_COMMANDS[name]?.args ?? {}) as ArgsDef);

  const valueOptions = new Set<string>();
  const flags = new Set(HELP_FLAGS);
  for (const [option, def] of args) {
    if (def.type === "string") valueOptions.add(option);
    else if (def.type !== "positional") flags.add(option);
  }
  const positionals = args.filter(([, def]) => def.type === "positional");
  // Citty requires a positional unless it sets `required: false` or a default.
  const requiredPositionals = positionals
    .filter(([, def]) => def.required !== false && def.default === undefined)
    .map(([option]) => option.toUpperCase());
  const maxPositionals = VARIADIC_COMMANDS.has(name)
    ? Infinity
    : positionals.length;

  return {valueOptions, flags, requiredPositionals, maxPositionals};
}

/**
 * Citty ignores unknown options and extra arguments, and gives an option with
 * no value an empty one, so a mistyped or misplaced argument would run the
 * command with defaults the caller did not mean.
 */
function argvProblem(name: string, argv: readonly string[]) {
  // Citty shows help when a help flag appears anywhere.
  if (argv.some((arg) => HELP_ARGS.has(arg))) return;

  const {valueOptions, flags, requiredPositionals, maxPositionals} =
    commandArgs(name);
  const unknown: string[] = [];
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("-") || arg === "-") {
      positionals.push(arg);
      continue;
    }

    const body = arg.replace(/^--?/u, "");
    const split = body.indexOf("=");
    const option = split === -1 ? body : body.slice(0, split);
    const value = split === -1 ? undefined : body.slice(split + 1);
    if (!valueOptions.has(option)) {
      if (!flags.has(option.replace(/^no-/u, ""))) unknown.push(arg);
      continue;
    }
    if (value === "") return `${arg} needs a value`;
    if (value !== undefined) continue;
    const next = argv[i + 1];
    if (next === undefined || (next.startsWith("-") && next !== "-")) {
      return `${arg} needs a value`;
    }
    i++;
  }

  const takesPrompt = PI_ARGS_COMMANDS.has(name);
  if (unknown.length > 0) {
    const hint = takesPrompt ? " Pass Pi flags after --." : "";
    return `Unknown option ${unknown.join(", ")} for ${name}.${hint}`;
  }
  if (positionals.length > maxPositionals) {
    const extra = positionals.slice(maxPositionals).join(" ");
    const hint = takesPrompt ? " Quote a prompt that has spaces." : "";
    return `Unexpected argument ${extra} for ${name}.${hint}`;
  }
  const missing = requiredPositionals[positionals.length];
  if (missing) return `Missing ${missing} for ${name}`;
}

function validateArgv(cliArgs: readonly string[], piArgs: readonly string[]) {
  const [name = "", ...rest] = cliArgs;
  if (!Object.hasOwn(SUB_COMMANDS, name)) {
    if (HELP_ARGS.has(name)) return;
    if (!name.startsWith("-")) {
      const names = Object.keys(SUB_COMMANDS).join(", ");
      return `Unknown command ${name}. Commands: ${names}`;
    }
    // Citty prints the version only when the flag stands alone, and otherwise
    // runs the command after it.
    if (ROOT_VERSION_FLAGS.has(name) && rest.length === 0) return;
    return `Unknown option ${name}. Put options after the command.`;
  }

  if (piArgs.length > 0 && !PI_ARGS_COMMANDS.has(name)) {
    return "Pi flags after -- are only accepted by start and continue";
  }
  return argvProblem(name, rest);
}

// Everything after `--` belongs to the child's pi command; citty would
// otherwise read those flags as positionals such as PROMPT.
const {cliArgs, piArgs} = splitPiArgs(process.argv.slice(2));
const [name = ""] = cliArgs;
const problem = name ? validateArgv(cliArgs, piArgs) : undefined;

if (!name) {
  process.stderr.write(`${await renderUsage(command)}\n`);
  process.exitCode = USAGE_EXIT_CODE;
} else if (problem) {
  const helpFor = Object.hasOwn(SUB_COMMANDS, name) ? ` ${name}` : "";
  process.stderr.write(
    `error: ${problem}\nRun pi-agency${helpFor} --help for usage.\n`,
  );
  process.exitCode = USAGE_EXIT_CODE;
} else {
  await runMain(command, {showUsage, rawArgs: cliArgs});
}
