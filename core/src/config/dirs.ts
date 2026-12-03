import os from "node:os";
import path from "node:path";

/** Env var naming the global Agency folder in place of `~/.agents/agency`. */
export const AGENCY_DIR_ENV = "AGENCY_DIR";

/** The global Agency folder, which holds config and data. */
export function globalAgencyDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const override = env[AGENCY_DIR_ENV];
  return override
    ? path.resolve(override)
    : path.join(os.homedir(), ".agents", "agency");
}

/** A project's Agency folder. */
export function projectAgencyDir(cwd: string): string {
  return path.join(cwd, ".agents", "agency");
}
