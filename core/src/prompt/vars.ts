import os from "node:os";
import type {HarnessId} from "../config/types.js";
import {formatLocalDate} from "../utils/date.js";

const HARNESS_NAMES: Record<HarnessId, string> = {
  pi: "Pi",
  claude: "Claude Code",
};

/** The variables every harness gives its templates. Each harness adds its own. */
export type SharedTemplateVars = {
  harness: HarnessId;
  harnessName: string;
  isPi: boolean;
  isClaude: boolean;
  cwd: string;
  date: string;
  platform: NodeJS.Platform;
  homedir: string;
  user: string;
  modelId: string | null;
};

export function buildSharedTemplateVars(input: {
  harness: HarnessId;
  cwd: string;
  modelId: string | null;
}): SharedTemplateVars {
  return {
    harness: input.harness,
    harnessName: HARNESS_NAMES[input.harness],
    isPi: input.harness === "pi",
    isClaude: input.harness === "claude",
    cwd: input.cwd,
    date: formatLocalDate(new Date()),
    platform: os.platform(),
    homedir: os.homedir(),
    user: os.userInfo().username,
    modelId: input.modelId,
  };
}
