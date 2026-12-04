#!/usr/bin/env node
/**
 * Prints every Pi package's CHANGELOG sections after `from`, up to and
 * including `to`, read from the tagged upstream source at `to`. Run it from the
 * repository root.
 *
 * Usage: changelog.ts [from] [to]. `from` defaults to the version
 * `harness/pi/package.json` pins, and `to` to the latest release.
 */
import {execFileSync} from "node:child_process";
import {existsSync, readdirSync, readFileSync} from "node:fs";
import path from "node:path";
import {z} from "zod";

const AGENT = "@earendil-works/pi-coding-agent";

const ManifestSchema = z.object({
  devDependencies: z.object({[AGENT]: z.string()}),
});

const run = (cmd: string, args: string[]) =>
  execFileSync(cmd, args, {encoding: "utf8"}).trim();

function compare(a: string, b: string) {
  const [pa, pb] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) {
    const diff = (pa?.[i] ?? 0) - (pb?.[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const pinned = () =>
  ManifestSchema.parse(
    JSON.parse(readFileSync("harness/pi/package.json", "utf8")),
  ).devDependencies[AGENT];

const [from = pinned(), to = run("npm", ["view", AGENT, "version"])] =
  process.argv.slice(2);

// opensrc prints the coding-agent package folder inside the tagged monorepo.
const agentDir = run("opensrc", ["path", `npm:${AGENT}@${to}`])
  .split("\n")
  .at(-1);
if (!agentDir) throw new Error(`opensrc found no source for ${AGENT}@${to}`);
const packagesDir = path.resolve(agentDir, "..");

console.log(`Changes after ${from} up to ${to} (source: ${packagesDir})`);
for (const dir of readdirSync(packagesDir).toSorted()) {
  const file = path.join(packagesDir, dir, "CHANGELOG.md");
  if (!existsSync(file)) continue;

  const sections = readFileSync(file, "utf8")
    .split(/^(?=## \[)/mu)
    .filter((section) => {
      const version = /^## \[(\d+\.\d+\.\d+)\]/u.exec(section)?.[1];
      return (
        version !== undefined &&
        compare(version, from) > 0 &&
        compare(version, to) <= 0
      );
    });
  if (sections.length > 0) {
    console.log(`\n# ${dir}\n\n${sections.join("").trim()}`);
  }
}
