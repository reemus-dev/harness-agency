import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, expect, test, vi} from "vitest";
import {AGENCY_DIR_ENV} from "@reemus/harness-agency-core";
import {reportPrompt} from "../harness/claude/src/report.js";

const GIVEN = [
  {id: "lean_body", scope: "shared", size: 11},
  {id: "pronouns", scope: "session", size: 8},
  {id: "memory", scope: "session", size: 6},
] as const;

/** What Claude Code would send now: `pronouns` excluded, the agent's text last. */
const FRESH = [
  {id: "lean_body", scope: "shared", text: "Shared text"},
  {id: "memory", scope: "session", text: "Memory"},
  {id: "agency:text:1", scope: "session", text: "Agent text"},
] as const;

const IDENTITY = "You are Claude Code.";
const SENT_AS_FRESH = [IDENTITY, "Shared text", "Memory\n\nAgent text"];

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

test("before the first request, the report holds the fresh render alone", async () => {
  const {summary, prompt} = await report(null);

  expect(summary).toContain("sent no request yet");
  expect(prompt).toMatch(/^## Fresh render, not sent/u);
  expect(prompt).toContain("Agent text");
});

test("a session that keeps no transcript shows the fresh render, as unknown", async () => {
  const {summary, prompt} = await report("none kept");

  expect(summary).toContain("keeps no transcript");
  expect(prompt).toMatch(/^## Fresh render\n/u);
});

test("names the agent, what Agency did with each given section, and names that matched none", async () => {
  const {summary} = await report(
    null,
    '{{% claude_section "memory" %}}\n{{% claude_section "absent" %}}\nAgent text',
  );

  expect(summary).toMatch(/^Agent: Main \(main\)/u);
  expect(summary).toContain('claude_section "absent"');
  expect(summary).toContain('claude.excludeSections "typo"');
  expect(tableRows(summary)).toEqual([
    ["lean_body", "shared", "11", "kept"],
    ["pronouns", "session", "8", "excluded"],
    ["memory", "session", "6", "placed"],
  ]);
});

test("a sent prompt that is the fresh render matches it", async () => {
  const {summary, prompt} = await report([requestWith(SENT_AS_FRESH)]);

  expect(summary).toContain("matches a fresh render");
  expect(prompt).not.toContain("not sent");
});

test("text Claude Code adds after the sections still matches, and is shown", async () => {
  const sent = [IDENTITY, "Shared text", "Memory\n\nAgent text\n\nAdded note"];

  const {summary, prompt} = await report([requestWith(sent)]);

  expect(summary).toContain("holds every section of a fresh render");
  expect(summary).toContain("Added note");
  expect(prompt).toContain("### After the session sections");
});

test("a sent prompt that an edit has left behind differs, and both are shown", async () => {
  const sent = [IDENTITY, "Shared text", "Memory\n\nOlder agent text"];

  const {summary, prompt} = await report([requestWith(sent)]);

  expect(summary).toContain("differs from a fresh render");
  expect(prompt).toContain("Older agent text");
  expect(prompt).toContain("## Fresh render, not sent");
});

test("the last request decides what was sent", async () => {
  const older = [IDENTITY, "Shared text", "Memory\n\nOlder agent text"];

  const {summary} = await report([
    requestWith(older, "first"),
    requestWith(SENT_AS_FRESH, "second"),
    requestWith(older, "third"),
    // A later request reuses a shape by its hash, without a new shape record.
    {type: "api-request", shapeHash: "second"},
  ]);

  expect(summary).toContain("matches a fresh render");
});

test("an agent that fails to render is reported, with the sections unchanged", async () => {
  const {summary} = await report(
    null,
    "{{% claude_cache_boundary %}}".repeat(2),
  );

  expect(summary).toMatch(/^Agency left the system prompt unchanged: /u);
  expect(tableRows(summary).map((row) => row.at(-1))).toEqual([
    "kept",
    "kept",
    "kept",
  ]);
});

/** The records one request writes to a Claude Code transcript. */
function requestWith(system: readonly string[], shapeHash = "hash") {
  return [
    {
      type: "api-request-shape",
      shapeHash,
      shape: {system: system.map((text) => ({type: "text", text}))},
    },
    {type: "api-request", shapeHash},
  ];
}

/**
 * Reports on a scratch Agency folder whose agent places `memory` and excludes
 * `pronouns`. `records` is the transcript, null before the first request, or
 * "none kept" for a session that keeps no transcript.
 */
async function report(
  records: readonly unknown[] | "none kept" | null,
  agentFile = '{{% claude_section "memory" %}}\nAgent text',
) {
  const root = await mkdtemp(path.join(tmpdir(), "agency-report-"));
  tempDirs.push(root);

  const globalDir = path.join(root, "agency");
  await mkdir(path.join(globalDir, "agents"), {recursive: true});
  await writeFile(path.join(globalDir, "agents", "main.md"), agentFile);
  await writeFile(
    path.join(globalDir, "settings.yaml"),
    [
      "defaultAgent: main",
      "agents:",
      "  main:",
      "    name: Main",
      "    mode: primary",
      "    claude.excludeSections: [pronouns, typo]",
      "",
    ].join("\n"),
  );
  vi.stubEnv(AGENCY_DIR_ENV, globalDir);

  const transcriptPath =
    records === "none kept" ? "" : path.join(root, "transcript.jsonl");
  if (records !== null && records !== "none kept") {
    const lines = records.flat().map((record) => JSON.stringify(record));
    await writeFile(transcriptPath, `${lines.join("\n")}\n`);
  }

  return reportPrompt({
    command: "report",
    cwd: path.join(root, "project"),
    model: "test-model",
    transcriptPath,
    given: [...GIVEN],
    fresh: [...FRESH],
  });
}

/** The cells of the summary's section table, without its head. */
function tableRows(summary: string) {
  const table = /```text\n(?<rows>[\s\S]*?)\n```/u.exec(summary);

  return (table?.groups?.rows ?? "")
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s{2,}/u));
}
