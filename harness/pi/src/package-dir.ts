import path from "node:path";
import {AGENCY_PI_EXTENSION_ENV} from "./constants.js";

/**
 * This package's folder, which child sessions load as their Agency extension.
 * This module sits one level below it in the source tree, and the build writes
 * every output file one level below it, so the same step up holds for both.
 */
export const PACKAGE_DIR = path.resolve(import.meta.dirname, "..");

/** The Agency extension that subagents load, from `AGENCY_PI_EXTENSION` if set. */
export function subagentAgency(env: NodeJS.ProcessEnv = process.env) {
  const replacement = env[AGENCY_PI_EXTENSION_ENV];
  return replacement
    ? {agencyExtensionPath: replacement, replaceInstalledAgency: true}
    : {agencyExtensionPath: PACKAGE_DIR, replaceInstalledAgency: false};
}
