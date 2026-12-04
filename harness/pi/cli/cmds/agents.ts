import path from "node:path";
import {defineCommand} from "citty";
import {loadAgencyConfig, projectAgencyDir} from "@reemus/harness-agency-core";
import {pathExists} from "@reemus/harness-agency-core/utils/filesystem";
import {renderYaml} from "@reemus/harness-agency-core/utils/text";
import {
  type Agent,
  AGENT_DIR_FLAG_MESSAGE,
  isAgentDirFlag,
  PiHarnessSchemas,
} from "../../src/config.js";
import {clip, report, tildify, writeJsonLine} from "../output.js";
import {piProjectTrust} from "../pi-preflight.js";

const DESCRIPTION_WIDTH = 80;

const CWD_ARG = {
  type: "string",
  description: "Project whose agents to load (Default: current directory)",
  valueHint: "dir",
} as const;

/**
 * Agents that can run as subagents, the same set the Pi tool offers. A project
 * that Pi does not trust adds none, and a note on stderr says so. `takesPiArgs`
 * marks a command that takes Pi flags after `--`.
 */
async function loadSubagents(
  cwd: string,
  projectTrusted: boolean,
  takesPiArgs: boolean,
): Promise<readonly Agent[]> {
  const config = await loadAgencyConfig({
    cwd,
    harness: PiHarnessSchemas,
    projectTrusted,
  });

  if (config.untrustedProjectDir) {
    const remedy = takesPiArgs
      ? "run /trust in Pi there, or add -- --approve"
      : "run /trust in Pi there";
    process.stderr.write(
      `Using global Agency config only: ${tildify(cwd)} is not a trusted project. To use its .agents/agency, ${remedy}.\n`,
    );
  }

  return config.agents.filter((agent) => agent.settings.mode !== "primary");
}

/** Listing agents in a folder without project config needs no answer from Pi. */
async function listingProjectTrusted(cwd: string): Promise<boolean> {
  return (
    (await pathExists(projectAgencyDir(cwd))) &&
    (await piProjectTrust(cwd, [])).trusted
  );
}

function findSubagent(agents: readonly Agent[], id: string): Agent {
  const agent = agents.find((candidate) => candidate.id === id);
  if (agent) return agent;

  const available = agents.map((candidate) => candidate.id).join(", ");
  throw new Error(
    `Agent "${id}" not found. Available agents: ${available || "none"}`,
  );
}

/**
 * The agent a launch runs, with Pi's trust decision and config folder. The
 * child and its own subagents follow both.
 */
export async function loadSubagent(
  cwd: string,
  id: string,
  piArgs: readonly string[],
) {
  if (piArgs.some(isAgentDirFlag)) throw new Error(AGENT_DIR_FLAG_MESSAGE);

  const {trusted: projectTrusted, agentDir: piAgentDir} = await piProjectTrust(
    cwd,
    piArgs,
  );
  const agents = await loadSubagents(cwd, projectTrusted, true);
  return {agent: findSubagent(agents, id), projectTrusted, piAgentDir};
}

export const agentsCommand = defineCommand({
  meta: {
    name: "agents",
    description: "List agents that can run as subagents, in short form",
  },
  args: {
    cwd: CWD_ARG,
    json: {type: "boolean", description: "Print one JSON object per agent"},
  },
  run: ({args}) =>
    report(async () => {
      const cwd = path.resolve(args.cwd ?? ".");
      const agents = await loadSubagents(
        cwd,
        await listingProjectTrusted(cwd),
        false,
      );

      for (const agent of agents) {
        const {description = "", variants} = agent.settings;
        const variantIds = Object.keys(variants);

        if (args.json) {
          writeJsonLine({id: agent.id, description, variants: variantIds});
          continue;
        }

        const count = variantIds.length;
        const suffix =
          count === 0 ? "" : ` (${count} variant${count === 1 ? "" : "s"})`;
        process.stdout.write(
          `${agent.id}: ${clip(description, DESCRIPTION_WIDTH)}${suffix}\n`,
        );
      }
    }),
});

export const agentCommand = defineCommand({
  meta: {
    name: "agent",
    description: "Show one agent's full description, variants, and settings",
  },
  args: {
    id: {type: "positional", description: "Agent ID", required: true},
    cwd: CWD_ARG,
    json: {type: "boolean", description: "Print the agent as JSON"},
  },
  run: ({args}) =>
    report(async () => {
      const cwd = path.resolve(args.cwd ?? ".");
      const agents = await loadSubagents(
        cwd,
        await listingProjectTrusted(cwd),
        false,
      );
      const agent = findSubagent(agents, args.id);

      const {id, scope, settings} = agent;

      if (args.json) {
        writeJsonLine({id, scope, promptPath: agent.path, settings});
        return;
      }

      const {name: _name, description, ...rest} = settings;
      process.stdout.write(
        [
          `${id} (${scope})`,
          `Prompt: ${tildify(agent.path)}`,
          "",
          description ?? "(no description)",
          "",
          renderYaml(rest),
        ].join("\n"),
      );
    }),
});
