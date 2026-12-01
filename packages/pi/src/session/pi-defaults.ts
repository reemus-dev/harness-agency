import path from "node:path";
import {getAgentDir} from "@earendil-works/pi-coding-agent";
import {readJsonFileIfExists} from "@reemus/harness-agency-core/utils/filesystem";

type PiSettingsFile = {
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: string;
};

/**
 * Reads Pi's global default provider, model and thinking level from its
 * settings.json. Returns null when the file does not exist.
 */
export async function readPiAgentDefaults() {
  const settings = await readJsonFileIfExists<PiSettingsFile>(
    path.join(getAgentDir(), "settings.json"),
  );
  if (!settings) return null;

  return {
    provider: settings.defaultProvider,
    model: settings.defaultModel,
    thinking: settings.defaultThinkingLevel,
  };
}
