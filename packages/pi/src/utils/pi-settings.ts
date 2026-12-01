import {homedir} from "node:os";
import path from "node:path";
import {expandPath, readJsonFileIfExists} from "./filesystem.js";

/**
 * Pi resolves its agent dir from PI_CODING_AGENT_DIR when set (see getAgentDir
 * in pi-coding-agent), else ~/.pi/agent. Mirror that so our reads target the
 * same settings.json Pi itself uses.
 */
const PI_AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";

function piAgentDir(): string {
  const override = process.env[PI_AGENT_DIR_ENV]?.trim();
  if (override) return expandPath(override);
  return path.join(homedir(), ".pi", "agent");
}

/** Pi's global model/thinking defaults from settings.json. */
type PiAgentDefaults = {
  provider?: string;
  model?: string;
  thinking?: string;
};

type PiSettingsFile = {
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: string;
};

/**
 * Reads Pi's global default provider/model/thinking from settings.json. Returns
 * null when the file does not exist.
 */
export async function readPiAgentDefaults(
  settingsPath: string = path.join(piAgentDir(), "settings.json"),
): Promise<PiAgentDefaults | null> {
  const settings = await readJsonFileIfExists<PiSettingsFile>(settingsPath);
  if (!settings) return null;

  return {
    provider: settings.defaultProvider,
    model: settings.defaultModel,
    thinking: settings.defaultThinkingLevel,
  };
}
