import {z} from "zod";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  ACTIVE_AGENT_SELECTION_DATA_VERSION,
  ACTIVE_AGENT_SELECTION_ENTRY_TYPE,
  BASELINE_TOOLS_DATA_VERSION,
  BASELINE_TOOLS_ENTRY_TYPE,
} from "../constants.js";

/**
 * Persisted agent choice. `agentId: null` records an explicit baseline
 * selection so it survives reload/resume/fork and suppresses the configured
 * `defaultAgent`.
 */
const SelectionDataSchema = z.object({
  v: z.literal(ACTIVE_AGENT_SELECTION_DATA_VERSION),
  agentId: z.string().nullable(),
});

type SelectionData = z.infer<typeof SelectionDataSchema>;

/**
 * Tools active before Agency first applied an agent. Pi restores the
 * transcript's last tool set on resume, which may be an agent's, so "Default
 * Pi" cannot re-derive this from the live set.
 */
const BaselineToolsDataSchema = z.object({
  v: z.literal(BASELINE_TOOLS_DATA_VERSION),
  tools: z.array(z.string()),
});

type BaselineToolsData = z.infer<typeof BaselineToolsDataSchema>;

/** Appends the active-agent choice as a branch-local session entry. */
export function appendAgentSelectionEntry(
  pi: ExtensionAPI,
  agentId: string | null,
) {
  pi.appendEntry<SelectionData>(ACTIVE_AGENT_SELECTION_ENTRY_TYPE, {
    v: ACTIVE_AGENT_SELECTION_DATA_VERSION,
    agentId,
  });
}

/**
 * Reads the most recent valid selection on the active branch, or `undefined`
 * when the user has not chosen in this session.
 */
export function readAgentSelectionEntry(
  ctx: ExtensionContext,
): Pick<SelectionData, "agentId"> | undefined {
  const data = readLatestEntry(
    ctx,
    ACTIVE_AGENT_SELECTION_ENTRY_TYPE,
    SelectionDataSchema,
  );
  return data && {agentId: data.agentId};
}

/** Appends the baseline tool set as a branch-local session entry. */
export function appendBaselineToolsEntry(
  pi: ExtensionAPI,
  tools: readonly string[],
) {
  pi.appendEntry<BaselineToolsData>(BASELINE_TOOLS_ENTRY_TYPE, {
    v: BASELINE_TOOLS_DATA_VERSION,
    tools: [...tools],
  });
}

/** Reads the baseline tool set recorded on the active branch, if any. */
export function readBaselineToolsEntry(ctx: ExtensionContext) {
  return readLatestEntry(
    ctx,
    BASELINE_TOOLS_ENTRY_TYPE,
    BaselineToolsDataSchema,
  )?.tools;
}

/**
 * Scans the branch path (root to leaf) in reverse so a fork restores the entry
 * that was current at the fork point. Malformed entries are skipped in favor of
 * older valid ones.
 */
function readLatestEntry<T>(
  ctx: ExtensionContext,
  customType: string,
  schema: z.ZodType<T>,
): T | undefined {
  const branch = ctx.sessionManager.getBranch();

  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry?.type !== "custom") continue;
    if (entry.customType !== customType) continue;

    const parsed = schema.safeParse(entry.data);
    if (parsed.success) return parsed.data;
  }

  return;
}
