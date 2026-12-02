import {createReadStream} from "node:fs";
import {writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {createInterface} from "node:readline";
import {z} from "zod";
import {pathExists} from "@reemus/harness-agency-core/utils/filesystem";
import {SectionScopeSchema} from "./layout.js";
import {RenderResponseSchema} from "./prompt.js";

export const ReportRequestSchema = z.strictObject({
  command: z.literal("report"),
  sessionId: z.string().min(1),
  /**
   * The main conversation's transcript. It is empty when the session keeps
   * none, and names no file before the first request.
   */
  transcriptPath: z.string(),
  /** The sections Claude Code composed, before Agency arranged them. */
  given: z.array(
    z.strictObject({
      id: z.string(),
      scope: SectionScopeSchema,
      size: z.number(),
    }),
  ),
  /** What the render of those sections answered, or why it failed. */
  outcome: z.union([RenderResponseSchema, z.strictObject({error: z.string()})]),
  /** The whole prompt as Claude Code would send it now. */
  fresh: z.array(
    z.strictObject({
      id: z.string(),
      scope: SectionScopeSchema,
      text: z.string(),
    }),
  ),
});

type ReportRequest = z.infer<typeof ReportRequestSchema>;
type FreshSection = ReportRequest["fresh"][number];

export type ReportResponse = {
  /** The summary a person reads in the terminal. */
  text: string;
};

/**
 * Compares the system prompt the session sent with a fresh render, and writes
 * both to a file. The answer is a summary that names the file.
 */
export async function writePromptReport(
  request: ReportRequest,
): Promise<ReportResponse> {
  const sent = (await pathExists(request.transcriptPath))
    ? await readSentBlocks(request.transcriptPath)
    : null;
  const extras = sent === null ? null : findExtras(request.fresh, sent);

  const opening = [agentLine(request.outcome), statusLine(sent, extras)];
  const unmatched = unmatchedLine(request.outcome);
  const rows = sectionRows(request);

  const file = path.join(tmpdir(), `agency-prompt-${request.sessionId}.md`);
  await writeFile(
    file,
    [
      "# Agency prompt",
      ...opening,
      "## Sections Claude Code gave",
      markdownTable(rows),
      ...(unmatched === null ? [] : [unmatched]),
      ...promptViews(request.fresh, sent, extras),
      "",
    ].join("\n\n"),
  );

  return {
    text: [
      ...opening,
      `Sections Claude Code gave:\n${alignedTable(rows)}`,
      ...(unmatched === null ? [] : [unmatched]),
      `Full text: ${file}`,
    ].join("\n\n"),
  };
}

// ─── The Sent Prompt ───

const ShapeRecordSchema = z.object({
  type: z.literal("api-request-shape"),
  shapeHash: z.string(),
  shape: z.object({system: z.array(z.object({text: z.string()}))}),
});
const RequestRecordSchema = z.object({
  type: z.literal("api-request"),
  shapeHash: z.string(),
});

/**
 * Reads the system blocks of the last request in a Claude Code transcript, or
 * null when it holds no request. A request record names its system prompt by
 * the hash of a shape record, which many requests share.
 */
async function readSentBlocks(transcriptPath: string) {
  const systems = new Map<string, string[]>();
  let lastHash: string | null = null;

  const lines = createInterface({
    input: createReadStream(transcriptPath, "utf8"),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (!line.includes('"api-request')) continue;

    const record: unknown = JSON.parse(line);
    const shape = ShapeRecordSchema.safeParse(record);
    if (shape.success) {
      systems.set(
        shape.data.shapeHash,
        shape.data.shape.system.map((block) => block.text),
      );
      continue;
    }

    const request = RequestRecordSchema.safeParse(record);
    if (request.success) lastHash = request.data.shapeHash;
  }
  if (lastHash === null) return null;

  const blocks = systems.get(lastHash);
  if (!blocks) {
    throw new Error(
      "The transcript's last request has no system prompt this version of Agency can read",
    );
  }
  return blocks;
}

const SCOPES = ["shared", "session"] as const;

/** What a sent prompt holds besides the sections of a fresh render. */
type SentExtras = {
  /** The block Claude Code sends ahead of the sections, when it sends one. */
  opening: string | null;
  /** The text after a side's sections. Claude Code adds some as it sends. */
  after: {scope: FreshSection["scope"]; text: string}[];
};

/**
 * Finds what a request's system blocks hold besides these sections, or null
 * when the blocks do not hold them. Claude Code sends each side of the cache
 * boundary as one block, its sections joined by a blank line, after at most one
 * block of its own.
 */
function findExtras(
  sections: readonly FreshSection[],
  blocks: readonly string[],
): SentExtras | null {
  const sides = SCOPES.map((scope) => ({
    scope,
    text: joinSections(sections, scope),
  })).filter((side) => side.text !== "");
  const own = blocks.length - sides.length;
  if (own !== 0 && own !== 1) return null;

  const after: SentExtras["after"] = [];
  for (const [index, {scope, text}] of sides.entries()) {
    const block = blocks[own + index];
    if (!block?.startsWith(text)) return null;

    const rest = block.slice(text.length);
    if (rest !== "" && !rest.startsWith(SECTION_BREAK)) return null;
    if (rest !== "")
      after.push({scope, text: rest.slice(SECTION_BREAK.length)});
  }

  return {opening: own === 1 ? (blocks[0] ?? null) : null, after};
}

const SECTION_BREAK = "\n\n";
const AFTER_PREVIEW_LENGTH = 60;

function joinSections(
  sections: readonly FreshSection[],
  scope: FreshSection["scope"],
) {
  return sections
    .filter((section) => section.scope === scope)
    .map((section) => section.text)
    .join(SECTION_BREAK);
}

// ─── Wording ───

function agentLine(outcome: ReportRequest["outcome"]) {
  if ("error" in outcome) {
    return `Agency left the system prompt unchanged: ${outcome.error}`;
  }
  if (outcome.agent === null) {
    return "Agency has no default agent on Claude Code, so the system prompt is Claude Code's own.";
  }

  const {id, name} = outcome.agent;
  return `Agent: ${name === null ? id : `${name} (${id})`}`;
}

function statusLine(sent: readonly string[] | null, extras: SentExtras | null) {
  if (sent === null) {
    return "This session has sent no request yet. The fresh render is what its first request would send.";
  }
  if (extras === null) {
    return "The prompt this session sent differs from a fresh render. A change reaches the prompt in a new session, or after /clear or /compact.";
  }

  const [after] = extras.after;
  if (!after) return "The prompt this session sent matches a fresh render.";

  // Claude Code adds text there as it sends, and so does an edit that removed
  // the agent's last sections. Its first words tell the two apart.
  const added = extras.after.reduce((sum, {text}) => sum + text.length, 0);
  const start = after.text.split("\n", 1)[0]?.slice(0, AFTER_PREVIEW_LENGTH);
  return `The prompt this session sent holds every section of a fresh render, and ${added.toLocaleString("en-US")} more characters after them, which start: ${start}`;
}

function unmatchedLine(outcome: ReportRequest["outcome"]) {
  if ("error" in outcome || outcome.agent === null) return null;

  const names = [
    ...outcome.unmatched.tags.map((id) => `claude_section "${id}"`),
    ...outcome.unmatched.excludes.map((id) => `claude.excludeSections "${id}"`),
  ];
  return names.length === 0
    ? null
    : `Matched no section Claude Code gave: ${names.join(", ")}`;
}

// ─── The Section Table ───

const TABLE_HEAD = ["Section", "Side", "Characters", "Agency"] as const;

type TableRow = readonly [string, string, string, string];

function sectionRows({given, outcome}: ReportRequest): TableRow[] {
  const isArranged = !("error" in outcome) && outcome.agent !== null;
  const placed = new Set(isArranged ? outcome.placed : []);
  const arranged = new Set(
    isArranged ? outcome.sections.map(({id}) => id) : given.map(({id}) => id),
  );

  return given.map(({id, scope, size}) => {
    let action = "excluded";
    if (placed.has(id)) action = "placed";
    else if (arranged.has(id)) action = "kept";

    return [id, scope, size.toLocaleString("en-US"), action];
  });
}

function markdownTable(rows: readonly TableRow[]) {
  return [TABLE_HEAD, TABLE_HEAD.map(() => "---"), ...rows]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");
}

function alignedTable(rows: readonly TableRow[]) {
  const table = [TABLE_HEAD, ...rows];
  const widths = TABLE_HEAD.map((_, column) =>
    Math.max(...table.map((row) => row[column]?.length ?? 0)),
  );

  return table
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .map((line) => `  ${line}`)
    .join("\n");
}

// ─── The Two Views ───

function promptViews(
  fresh: readonly FreshSection[],
  sent: readonly string[] | null,
  extras: SentExtras | null,
) {
  const sectionView = ({id, scope, text}: FreshSection) => [
    `### \`${id}\` (${scope})`,
    fenced(text),
  ];

  if (extras !== null) {
    const view = ["## Sent, with every section of a fresh render"];
    if (extras.opening !== null) {
      view.push("### Claude Code's opening block", fenced(extras.opening));
    }

    for (const scope of SCOPES) {
      view.push(
        ...fresh
          .filter((section) => section.scope === scope)
          .flatMap(sectionView),
      );

      const extra = extras.after.find((after) => after.scope === scope);
      if (extra) {
        view.push(`### After the ${scope} sections`, fenced(extra.text));
      }
    }
    return view;
  }

  // A request record holds joined text without section ids.
  const sentView =
    sent === null
      ? []
      : [
          "## Sent",
          ...sent.flatMap((block, index) => [
            `### Block ${index + 1}`,
            fenced(block),
          ]),
        ];
  return [
    ...sentView,
    "## Fresh render, not sent",
    ...fresh.flatMap(sectionView),
  ];
}

/** Wraps text in a code fence longer than any run of backticks it holds. */
function fenced(text: string) {
  const longestRun = Math.max(
    2,
    ...(text.match(/`+/gu) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longestRun + 1);

  return `${fence}text\n${text}\n${fence}`;
}
