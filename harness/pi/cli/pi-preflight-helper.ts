import {writeSync} from "node:fs";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {resolveExtensionSelection} from "../src/subagent-tool/extension-selection.js";
import {parsePiArgs} from "../src/subagent-tool/pi-flags.js";
import {
  PREFLIGHT_REPLY_FD,
  PREFLIGHT_REQUEST_ENV,
  type PreflightReply,
  PreflightRequestSchema,
} from "./pi-preflight.js";

/**
 * A Pi extension that answers one request and exits. `pi-agency` loads it into
 * the `pi` on PATH, so Pi's parser and discovery run inside that Pi.
 */
export default async function preflightHelper() {
  writeSync(PREFLIGHT_REPLY_FD, JSON.stringify(await answer()));
  // The answer is the whole job. Pi must not go on to start a session.
  process.exit(0);
}

async function answer(): Promise<PreflightReply> {
  try {
    const {piArgs, ...request} = PreflightRequestSchema.parse(
      JSON.parse(process.env[PREFLIGHT_REQUEST_ENV] ?? ""),
    );
    const parsed = parsePiArgs(piArgs);
    return {
      ok: true,
      model: parsed.model,
      thinking: parsed.thinking,
      // The caller's flags follow the agent's on the child's command line.
      extensions: await resolveExtensionSelection({
        ...request,
        flags: [...request.flags, ...piArgs],
      }),
    };
  } catch (error) {
    return {ok: false, message: errorMessage(error)};
  }
}
