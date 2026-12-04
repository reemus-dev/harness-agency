import {
  type ExtensionContext,
  getAgentDir,
  hasTrustRequiringProjectResources,
  parseArgs,
  ProjectTrustStore,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {AGENCY_PROJECT_TRUST_ENV} from "./constants.js";
import {projectTrustEnv, recordedProjectTrust} from "./project-trust-env.js";

// Agency reads a project's `.agents/agency` only in a project Pi trusts. Pi
// asks about trust only when it finds a resource it protects, and treats any
// other folder as trusted, so Agency cannot take Pi's answer alone.
// [UNTIL] Pi tells extensions why it trusts a project.

/**
 * The trust decision for `cwd` without a trust flag, in Pi's order: the
 * decision saved for the folder or a parent, then `defaultProjectTrust`, where
 * only `always` trusts.
 */
export function projectTrusted(cwd: string): boolean {
  const agentDir = getAgentDir();
  const saved = new ProjectTrustStore(agentDir).get(cwd);
  if (saved !== null) return saved;

  const settings = SettingsManager.create(cwd, agentDir, {
    projectTrusted: false,
  });
  return settings.getDefaultProjectTrust() === "always";
}

/** The override in arguments meant for Pi, if any. */
export function trustOverride(args: readonly string[]): boolean | undefined {
  return parseArgs([...args]).projectTrustOverride;
}

type SessionStart = {
  /** The arguments Pi started with. */
  argv: readonly string[];
  /**
   * Whether a recorded decision for the folder holds: a subagent's, which its
   * parent made so both read the same agents, or one this process made before.
   * A primary session that is starting up decides afresh, since a record there
   * comes from the process that ran its command.
   */
  followRecord: boolean;
};

/** The trust decision for a Pi session that is starting. */
export function sessionProjectTrusted(
  ctx: ExtensionContext,
  start: SessionStart,
): boolean {
  const recorded = start.followRecord
    ? recordedProjectTrust(ctx.cwd)
    : undefined;
  if (recorded !== undefined) return recorded;

  const trusted = decideSessionTrust(ctx, start.argv);
  // Pi's `/reload` loads Agency afresh and keeps Pi's own decision, so the
  // reloaded Agency must find this one.
  process.env[AGENCY_PROJECT_TRUST_ENV] = projectTrustEnv(ctx.cwd, trusted);
  return trusted;
}

function decideSessionTrust(
  ctx: ExtensionContext,
  argv: readonly string[],
): boolean {
  const override = trustOverride(argv);
  if (override !== undefined) return override;

  // Pi's answer covers Agency's folder only when Pi made a decision.
  if (!ctx.isProjectTrusted()) return false;
  if (hasTrustRequiringProjectResources(ctx.cwd)) return true;
  return projectTrusted(ctx.cwd);
}
