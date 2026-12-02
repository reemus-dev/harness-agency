import {createReadStream} from "node:fs";
import {createInterface} from "node:readline";
import {z} from "zod";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {pathExists} from "@reemus/harness-agency-core/utils/filesystem";
import {type Arrangement, SectionScopeSchema} from "./layout.js";
import {renderClaudePrompt, type RenderResponse} from "./prompt.js";

const SCOPES = ["shared", "session"] as const;

/** What joins a side's sections in a request, and the parts of a report. */
const SECTION_BREAK = "\n\n";

export const ReportRequestSchema = z.strictObject({
  command: z.literal("report"),
  /** The session's project folder. */
  cwd: z.string().min(1),
  model: z.string(),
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

/** What Agency made of the given sections, or why it left them unchanged. */
type Outcome = RenderResponse | {error: string};

/** Both parts are Markdown. */
export type PromptReport = {
  /** The agent, whether the sent prompt is current, and each given section. */
  summary: string;
  /** The text of the sent prompt, and of a fresh render when the two differ. */
  prompt: string;
};

/** Compares the system prompt the session sent with a fresh render. */
export async function reportPrompt(
  request: ReportRequest,
): Promise<PromptReport> {
  const [sent, outcome] = await Promise.all([
    readSent(request.transcriptPath, request.fresh),
    renderClaudePrompt({
      cwd: request.cwd,
      model: request.model,
      sections: request.given.map(({id, scope}) => ({id, scope})),
    }).catch((error: unknown): Outcome => ({error: errorMessage(error)})),
  ]);
  const arrangement =
    "error" in outcome || outcome.agent === null ? null : outcome;

  return {
    summary: [
      agentLine(outcome),
      sentLine(sent),
      "Sections Claude Code gave:",
      sectionTable(request.given, arrangement),
      ...unmatchedLines(arrangement),
    ].join(SECTION_BREAK),
    prompt: promptViews(request.fresh, sent).join(SECTION_BREAK),
  };
}

// ─── The Sent Prompt ───

type Sent =
  /** `extras` is null when the blocks do not hold the fresh render. */
  | {state: "sent"; blocks: readonly string[]; extras: SentExtras | null}
  | {state: "not-sent"}
  /** The session keeps no transcript to read a request from. */
  | {state: "unreadable"};

async function readSent(
  transcriptPath: string,
  fresh: readonly FreshSection[],
): Promise<Sent> {
  if (transcriptPath === "") return {state: "unreadable"};

  const blocks = (await pathExists(transcriptPath))
    ? await readSentBlocks(transcriptPath)
    : null;
  return blocks === null
    ? {state: "not-sent"}
    : {state: "sent", blocks, extras: findExtras(fresh, blocks)};
}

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

const AFTER_PREVIEW_LENGTH = 60;

function agentLine(outcome: Outcome) {
  if ("error" in outcome) {
    return `Agency left the system prompt unchanged: ${outcome.error}`;
  }
  if (outcome.agent === null) {
    return "Agency has no default agent on Claude Code, so the system prompt is Claude Code's own.";
  }

  const {id, name} = outcome.agent;
  return `Agent: ${name === null ? id : `${name} (${id})`}`;
}

function sentLine(sent: Sent) {
  if (sent.state === "unreadable") {
    return "This session keeps no transcript, so the prompt it sent cannot be read. The fresh render is what a new session would send.";
  }
  if (sent.state === "not-sent") {
    return "This session has sent no request yet. The fresh render is what its first request would send.";
  }
  if (sent.extras === null) {
    return "The prompt this session sent differs from a fresh render. A change reaches the prompt in a new session, or after /clear or /compact.";
  }

  const [after] = sent.extras.after;
  if (!after) return "The prompt this session sent matches a fresh render.";

  // The transcript cannot tell the two causes apart. The first words can.
  const added = sent.extras.after.reduce((sum, {text}) => sum + text.length, 0);
  const start = after.text.split("\n", 1)[0]?.slice(0, AFTER_PREVIEW_LENGTH);
  return `The prompt this session sent holds every section of a fresh render, then ${added.toLocaleString("en-US")} more characters. Claude Code adds text there as it sends, and so does an edit that removed the end of the agent. They start: ${start}`;
}

function unmatchedLines(arrangement: Arrangement | null) {
  const names = [
    ...(arrangement?.unmatched.tags ?? []).map(
      (id) => `claude_section "${id}"`,
    ),
    ...(arrangement?.unmatched.excludes ?? []).map(
      (id) => `claude.excludeSections "${id}"`,
    ),
  ];
  return names.length === 0
    ? []
    : [`Matched no section Claude Code gave: ${names.join(", ")}`];
}

// ─── The Section Table ───

const TABLE_HEAD = ["Section", "Side", "Characters", "Agency"];

/**
 * A fenced table with aligned columns, which stays compact where Markdown is
 * drawn. With no arrangement, Claude Code's sections stand as given.
 */
function sectionTable(
  given: ReportRequest["given"],
  arrangement: Arrangement | null,
) {
  const placed = new Set(arrangement?.placed);
  const arranged = new Set((arrangement?.sections ?? given).map(({id}) => id));

  const rows = given.map(({id, scope, size}) => {
    let action = "excluded";
    if (placed.has(id)) action = "placed";
    else if (arranged.has(id)) action = "kept";

    return [id, scope, size.toLocaleString("en-US"), action];
  });

  const table = [TABLE_HEAD, ...rows];
  const widths = TABLE_HEAD.map((_, column) =>
    Math.max(...table.map((row) => row[column]?.length ?? 0)),
  );
  const lines = table.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd(),
  );

  return fenced(lines.join("\n"));
}

// ─── The Prompt's Text ───

function promptViews(fresh: readonly FreshSection[], sent: Sent) {
  const sectionView = ({id, scope, text}: FreshSection) => [
    `### \`${id}\` (${scope})`,
    fenced(text),
  ];

  const extras = sent.state === "sent" ? sent.extras : null;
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
    sent.state === "sent"
      ? [
          "## Sent",
          ...sent.blocks.flatMap((block, index) => [
            `### Block ${index + 1}`,
            fenced(block),
          ]),
        ]
      : [];
  return [
    ...sentView,
    sent.state === "unreadable"
      ? "## Fresh render"
      : "## Fresh render, not sent",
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
