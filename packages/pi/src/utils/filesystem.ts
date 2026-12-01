import {readFile} from "node:fs/promises";
import {homedir} from "node:os";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/gu;

function normalizeUnicodeSpaces(value: string): string {
  return value.replaceAll(UNICODE_SPACES, " ");
}

function normalizeAtPrefix(filePath: string): string {
  return filePath.startsWith("@") ? filePath.slice(1) : filePath;
}

export function expandPath(filePath: string): string {
  const normalized = normalizeUnicodeSpaces(normalizeAtPrefix(filePath));

  if (normalized === "~") {
    return homedir();
  }

  if (normalized.startsWith("~/")) {
    return homedir() + normalized.slice(1);
  }

  return normalized;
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
