import {z} from "zod";
import type {PromptPart} from "@reemus/harness-agency-core";

export const SectionScopeSchema = z.enum(["shared", "session"]);

type SectionScope = z.infer<typeof SectionScopeSchema>;

/** A section of the system prompt as Claude Code composed it. */
export type GivenSection = {id: string; scope: SectionScope};

type ArrangedSection = GivenSection & {text?: string};

export type Arrangement = {
  /** The whole prompt in order. A section without `text` is a given one. */
  sections: ArrangedSection[];
  /** The given sections that a `claude_section` tag placed. */
  placed: string[];
  /** Names that matched no given section, which may be typos. */
  unmatched: {tags: string[]; excludes: string[]};
};

/** Every section, in `claude.excludeSections`. */
const EVERY_SECTION = "*";

const BOUNDARY = Symbol("cache boundary");

type Entry = {id: string; text?: string};

/**
 * Arranges an agent file's parts and Claude Code's own sections into one
 * prompt. The single cache boundary decides every section's scope, so a
 * `shared` section never follows a `session` one, which Claude Code refuses.
 */
export function arrangeSections(
  parts: readonly PromptPart[],
  given: readonly GivenSection[],
  excludeSections: readonly string[],
): Arrangement {
  const givenScopes = new Map(given.map(({id, scope}) => [id, scope]));

  // A tag places its section whether or not the section is excluded.
  const tagged = parts.flatMap((part) =>
    part.kind === "claude_section" ? [part.id] : [],
  );
  const repeated = tagged.find((id, index) => tagged.indexOf(id) < index);
  if (repeated !== undefined) {
    throw new SyntaxError(`claude_section "${repeated}" appears twice`);
  }
  assertAtMostOnce(parts, "claude_sections_remaining");
  assertAtMostOnce(parts, "claude_cache_boundary");

  const excludesEvery = excludeSections.includes(EVERY_SECTION);
  const remaining = given.filter(
    ({id}) =>
      !tagged.includes(id) && !excludesEvery && !excludeSections.includes(id),
  );

  let entries: (Entry | typeof BOUNDARY)[] = [];
  let textCount = 0;
  for (const part of parts) {
    switch (part.kind) {
      case "text": {
        textCount += 1;
        entries.push({id: `agency:text:${textCount}`, text: part.text});
        break;
      }
      case "section": {
        entries.push({id: `agency:${part.name}`, text: part.text});
        break;
      }
      case "claude_section": {
        // Section ids differ by model and settings, so an absent one is skipped.
        if (givenScopes.has(part.id)) entries.push({id: part.id});
        break;
      }
      case "claude_sections_remaining": {
        entries.push(...remaining.map(toEntry));
        break;
      }
      case "claude_cache_boundary": {
        entries.push(BOUNDARY);
        break;
      }
    }
  }

  // Where the session side starts: after the boundary tag. Without a tag, the
  // boundary stays where Claude Code put it for as long as its shared sections
  // still open the prompt.
  const sessionSideOf = (list: typeof entries) => {
    const tagAt = list.indexOf(BOUNDARY);
    if (tagAt !== -1) return tagAt + 1;

    const end = list.findIndex(
      (entry) =>
        entry === BOUNDARY ||
        entry.text !== undefined ||
        givenScopes.get(entry.id) !== "shared",
    );
    return end === -1 ? list.length : end;
  };

  // Sections the file does not mention keep their side: the shared ones open
  // the prompt, and the others open the session side.
  if (!parts.some((part) => part.kind === "claude_sections_remaining")) {
    const opening = (scope: SectionScope) =>
      remaining.filter((section) => section.scope === scope).map(toEntry);
    const opened = [...opening("shared"), ...entries];
    const sessionSideAt = sessionSideOf(opened);

    entries = [
      ...opened.slice(0, sessionSideAt),
      ...opening("session"),
      ...opened.slice(sessionSideAt),
    ];
  }

  const sessionSideAt = sessionSideOf(entries);
  const sections: ArrangedSection[] = [];
  for (const [index, entry] of entries.entries()) {
    if (entry === BOUNDARY) continue;
    sections.push({
      ...entry,
      scope: index < sessionSideAt ? "shared" : "session",
    });
  }

  return {
    sections,
    placed: tagged.filter((id) => givenScopes.has(id)),
    unmatched: {
      tags: tagged.filter((id) => !givenScopes.has(id)),
      excludes: excludeSections.filter(
        (id) => id !== EVERY_SECTION && !givenScopes.has(id),
      ),
    },
  };
}

function toEntry({id}: GivenSection): Entry {
  return {id};
}

function assertAtMostOnce(
  parts: readonly PromptPart[],
  kind: "claude_sections_remaining" | "claude_cache_boundary",
) {
  if (parts.filter((part) => part.kind === kind).length > 1) {
    throw new SyntaxError(`${kind} appears twice`);
  }
}
