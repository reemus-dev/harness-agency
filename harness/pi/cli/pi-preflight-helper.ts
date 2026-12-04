import {writeSync} from "node:fs";
import path from "node:path";
import {getAgentDir} from "@earendil-works/pi-coding-agent";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {projectTrusted, trustOverride} from "../src/project-trust.js";
import {resolveExtensionSelection} from "../src/subagent-tool/extension-selection.js";
import {parsePiArgs} from "../src/subagent-tool/pi-flags.js";
import {
  type HelperReply,
  HelperRequestSchema,
  PREFLIGHT_REPLY_FD,
  PREFLIGHT_REQUEST_ENV,
} from "./pi-preflight.js";

/**
 * A Pi extension that answers one request and exits. `pi-agency` loads it into
 * the `pi` on PATH, so Pi's trust store, parser and discovery run inside that
 * Pi.
 */
export default async function preflightHelper() {
  writeSync(PREFLIGHT_REPLY_FD, JSON.stringify(await answer()));
  // The answer is the whole job. Pi must not go on to start a session.
  process.exit(0);
}

async function answer(): Promise<HelperReply> {
  try {
    const request = HelperRequestSchema.parse(
      JSON.parse(process.env[PREFLIGHT_REQUEST_ENV] ?? ""),
    );

    if (request.kind === "trust") {
      const {cwd, piArgs} = request;
      return {
        ok: true,
        trusted: trustOverride(piArgs) ?? projectTrusted(cwd),
        agentDir: path.resolve(getAgentDir()),
      };
    }

    const {kind: _kind, piArgs, ...launch} = request;
    const parsed = parsePiArgs(piArgs);

    return {
      ok: true,
      model: parsed.model,
      thinking: parsed.thinking,
      // The caller's flags follow the agent's on the child's command line.
      extensions: await resolveExtensionSelection({
        ...launch,
        flags: [...launch.flags, ...piArgs],
      }),
    };
  } catch (error) {
    return {ok: false, message: errorMessage(error)};
  }
}
