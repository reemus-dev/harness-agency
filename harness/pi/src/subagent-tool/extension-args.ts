import type {AgentSettings} from "../config.js";

export type ExtensionSelectionParams = {
  cwd: string;
  agencyExtensionPath: string;
  /**
   * Whether the child loads `agencyExtensionPath` in place of an installed
   * Agency, so its extensions must always be listed.
   */
  replaceInstalledAgency?: boolean;
  selection: AgentSettings["extensions"];
  /** The Pi flags the child gets, in order, ahead of Agency's trust flag. */
  flags: readonly string[];
  /** The trust decision for `cwd`, which a trust flag in `flags` replaces. */
  projectTrusted: boolean;
};

/** The Pi arguments that give a child its extensions. */
export type ExtensionArgs = {
  argv: string[];
  /** Pins the project trust decision that the selection was made under. */
  trustFlag?: string;
};

/**
 * Whether the child's extensions leave out some that Pi would load: the
 * selection's exclusions, or an installed Agency. Pi has no flag for that, so
 * only Pi's own discovery can turn it into arguments.
 */
export function needsDiscovery(
  params: Pick<
    ExtensionSelectionParams,
    "replaceInstalledAgency" | "selection"
  >,
): boolean {
  return (
    params.replaceInstalledAgency === true ||
    (params.selection.exclude?.length ?? 0) > 0
  );
}

/**
 * The arguments for a selection that removes nothing, which needs no Pi. The
 * child keeps the Agency that Pi loads, unless `base: none` leaves Pi's
 * extensions out, and then it loads `agencyExtensionPath`.
 */
export function extensionArgsWithoutExclusions(
  params: Pick<
    ExtensionSelectionParams,
    "agencyExtensionPath" | "selection" | "flags"
  >,
): ExtensionArgs {
  const {agencyExtensionPath, selection, flags} = params;
  const none = selection.base === "none";
  if (!none && (selection.include?.length ?? 0) === 0) return {argv: []};

  assertNoExtensionFlags(flags);

  const extensionSources = new Set(none ? [agencyExtensionPath] : []);
  for (const source of selection.include ?? []) extensionSources.add(source);
  return {
    argv: [
      ...(none ? ["--no-extensions"] : []),
      ...extensionSources.values().flatMap((source) => ["-e", source]),
    ],
  };
}

export function assertNoExtensionFlags(flags: readonly string[]) {
  if (
    flags.some(
      (flag) =>
        ["-e", "--extension", "-ne", "--no-extensions"].includes(flag) ||
        flag.startsWith("--extension="),
    )
  ) {
    throw new TypeError(
      "Configure child extensions through pi.extensions, not extension CLI flags, when selecting resources.",
    );
  }
}
