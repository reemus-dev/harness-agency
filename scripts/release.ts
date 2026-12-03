// Releases both packages at one version: checks everything, the gated tests
// included, sets the version, commits, tags, and pushes. The tag push starts
// the release workflow, which publishes to npm.
// Run it from a clean, current `main`: `mise run release <version>`.

import {execFileSync} from "node:child_process";
import {readFileSync, writeFileSync} from "node:fs";
import path from "node:path";
import {isRecord} from "@reemus/harness-agency-core/utils/guards";

const ROOT = path.resolve(import.meta.dirname, "..");
const PACKAGES = ["harness/pi", "harness/claude"];
const PLUGIN_MANIFEST = "harness/claude/.claude-plugin/plugin.json";

function fail(message: string): never {
  console.error(`release: ${message}`);
  process.exit(1);
}

function run(command: string, args: readonly string[]) {
  execFileSync(command, args, {cwd: ROOT, stdio: "inherit"});
}

function output(command: string, args: readonly string[]): string {
  return execFileSync(command, args, {cwd: ROOT, encoding: "utf8"}).trim();
}

function readJson(file: string): Record<string, unknown> {
  const value: unknown = JSON.parse(
    readFileSync(path.join(ROOT, file), "utf8"),
  );
  return isRecord(value) ? value : fail(`${file} is not a JSON object`);
}

/** The body of a package's changelog entry for `version`. */
function changelogEntry(packageDir: string, version: string): string {
  const file = path.join(packageDir, "CHANGELOG.md");
  const lines = readFileSync(path.join(ROOT, file), "utf8").split("\n");
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start === -1) fail(`${file} has no "## [${version}]" entry`);
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith("## "),
  );
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
}

const version = process.argv[2] ?? fail("usage: mise run release <version>");
if (!/^\d+\.\d+\.\d+$/u.test(version)) fail(`${version} is not x.y.z`);
const tag = `v${version}`;

// ─── Preconditions ───

if (output("git", ["branch", "--show-current"]) !== "main") {
  fail("run it on main");
}
if (output("git", ["status", "--porcelain"]) !== "") {
  fail("commit or stash your changes first");
}
run("git", ["fetch", "--quiet", "origin", "main", "--tags"]);
if (
  output("git", ["rev-parse", "HEAD"]) !==
  output("git", ["rev-parse", "origin/main"])
) {
  fail("main differs from origin/main");
}
if (output("git", ["tag", "--list", tag]) !== "") fail(`${tag} exists`);

const notes = PACKAGES.map((dir) => {
  const {name} = readJson(path.join(dir, "package.json"));
  return `## ${String(name)}\n\n${changelogEntry(dir, version)}`;
}).join("\n\n");

// ─── Checks ───

run("mise", ["run", "check"]);
run("mise", ["run", "test:e2e"]);

// ─── Version, commit, tag, push ───

run("npm", [
  "version",
  version,
  ...PACKAGES.flatMap((dir) => ["--workspace", dir]),
  "--no-git-tag-version",
  "--allow-same-version",
]);
const plugin = readJson(PLUGIN_MANIFEST);
plugin.version = version;
writeFileSync(
  path.join(ROOT, PLUGIN_MANIFEST),
  `${JSON.stringify(plugin, null, 2)}\n`,
);

if (output("git", ["status", "--porcelain"]) !== "") {
  run("git", [
    "commit",
    "--quiet",
    "--message",
    `chore: release ${tag}`,
    "--",
    ...PACKAGES.map((dir) => path.join(dir, "package.json")),
    PLUGIN_MANIFEST,
    "package-lock.json",
  ]);
}
// Verbatim, so the changelog headings survive as the release notes.
run("git", [
  "tag",
  "--annotate",
  "--cleanup=verbatim",
  "--message",
  notes,
  tag,
]);
run("git", ["push", "--atomic", "origin", "main", `refs/tags/${tag}`]);
console.log(`release: pushed ${tag}. The release workflow publishes it.`);
