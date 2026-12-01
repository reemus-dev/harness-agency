import os from "node:os";
import path from "node:path";

const AGENTS_DIR = ".agents";
const AGENCY_DIR = "agency";

/** Global Agency config + data root: `~/.agents/agency`. */
export function globalAgencyDir(homedir: string = os.homedir()): string {
  return path.join(homedir, AGENTS_DIR, AGENCY_DIR);
}
