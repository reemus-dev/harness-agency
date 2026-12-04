import {realpathSync} from "node:fs";
import {z} from "zod";
import {AGENCY_PROJECT_TRUST_ENV} from "./constants.js";

// The project trust decision Agency read its config under, kept in the
// environment so a child and a reloaded Agency find it. It holds only for the
// folder it names.

const RecordedDecisionSchema = z.strictObject({
  cwd: z.string(),
  trusted: z.boolean(),
});

export function projectTrustEnv(cwd: string, trusted: boolean): string {
  return JSON.stringify({cwd: canonical(cwd), trusted});
}

/** The recorded decision, when it holds for `cwd`. */
export function recordedProjectTrust(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean | undefined {
  const value = env[AGENCY_PROJECT_TRUST_ENV];
  if (!value) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return;
  }
  const decision = RecordedDecisionSchema.safeParse(parsed);
  if (!decision.success || decision.data.cwd !== canonical(cwd)) return;
  return decision.data.trusted;
}

function canonical(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}
