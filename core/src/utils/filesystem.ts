import {constants} from "node:fs";
import {access, readdir, readFile} from "node:fs/promises";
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

/** Read and parse a JSON file. Returns `null` if the file does not exist. */
export async function readJsonFileIfExists<T = unknown>(
  filePath: string,
): Promise<T | null> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }

    throw error;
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
