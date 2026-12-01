import type {
  buildSystemPrompt as BuildSystemPrompt,
  buildSystemPromptSections as BuildSystemPromptSections,
  diffSystemPromptSections as DiffSystemPromptSections,
  normalizeBuildSystemPromptOptions as NormalizeBuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent/dist/core/system-prompt.js";

// Pi's builder is private. A file URL bypasses package exports and
// extension-loader aliases while keeping the installed package's implementation.
const systemPrompt = (await import(
  new URL(
    "core/system-prompt.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  ).href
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
