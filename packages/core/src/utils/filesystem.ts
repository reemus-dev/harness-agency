import {constants} from "node:fs";
import {access, readdir} from "node:fs/promises";
import path from "node:path";
import {isNodeSystemError} from "./errors.js";

/** Check whether a path exists: file, directory, symlink, etc. */
export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the directory entries, returns `null` if the directory does not exist.
 * Returns absolute paths for each entry.
 */
export async function readdirIfExists(dir: string): Promise<string[] | null> {
  try {
    const entries = await readdir(dir);
    return entries.map((entry) => path.join(dir, entry));
  } catch (error) {
    if (isNodeSystemError(error) && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}
