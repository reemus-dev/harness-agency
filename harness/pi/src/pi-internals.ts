import path from "node:path";
import {pathToFileURL} from "node:url";
import {getPackageDir} from "@earendil-works/pi-coding-agent";
import type {
  buildSystemPrompt as BuildSystemPrompt,
  buildSystemPromptSections as BuildSystemPromptSections,
  diffSystemPromptSections as DiffSystemPromptSections,
  normalizeBuildSystemPromptOptions as NormalizeBuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent/dist/core/system-prompt.js";

// Pi's builder is private. A file URL bypasses package exports and
// extension-loader aliases while keeping the running Pi's implementation.
const systemPrompt = (await import(
  pathToFileURL(path.join(getPackageDir(), "dist", "core", "system-prompt.js"))
    .href
)) as {
  buildSystemPrompt: typeof BuildSystemPrompt;
  buildSystemPromptSections: typeof BuildSystemPromptSections;
  diffSystemPromptSections: typeof DiffSystemPromptSections;
  normalizeBuildSystemPromptOptions: typeof NormalizeBuildSystemPromptOptions;
};

export const buildSystemPrompt = systemPrompt.buildSystemPrompt;
export const normalizeBuildSystemPromptOptions =
  systemPrompt.normalizeBuildSystemPromptOptions;
export const buildSystemPromptSections = systemPrompt.buildSystemPromptSections;
export const diffSystemPromptSections = systemPrompt.diffSystemPromptSections;
