import path from "node:path";

/**
 * This package's folder, which child sessions load as their Agency extension.
 * This module sits one level below it in the source tree, and the build writes
 * every output file one level below it, so the same step up holds for both.
 */
export const PACKAGE_DIR = path.resolve(import.meta.dirname, "..");
