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
 * The trust decision for `cwd`, in Pi's order: an explicit `--approve` or
 * `--no-approve`, then the decision saved for the folder or a parent, then
 * `defaultProjectTrust`, where only `always` trusts.
 */
export function projectTrusted(cwd: string, override?: boolean): boolean {
  if (override !== undefined) return override;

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

/**
 * The trust decision for a Pi session that is starting. Call it on
 * `session_start`. A folder keeps its first decision for the life of the
 * process, as it does in Pi: the parent's, or one made while Pi's own decision
 * still describes the folder.
 */
export function sessionProjectTrusted(ctx: ExtensionContext): boolean {
  const recorded = recordedProjectTrust(ctx.cwd);
  if (recorded !== undefined) return recorded;

  const trusted = decideSessionTrust(ctx);
  // Pi's `/reload` loads Agency afresh and keeps Pi's own decision, so the
  // reloaded Agency must find this one.
  process.env[AGENCY_PROJECT_TRUST_ENV] = projectTrustEnv(ctx.cwd, trusted);
  return trusted;
}

function decideSessionTrust(ctx: ExtensionContext): boolean {
  const override = trustOverride(process.argv.slice(2));
  if (override !== undefined) return override;

  // Pi's answer covers Agency's folder only when Pi made a decision.
  if (!ctx.isProjectTrusted()) return false;
  if (hasTrustRequiringProjectResources(ctx.cwd)) return true;
  return projectTrusted(ctx.cwd);
}
