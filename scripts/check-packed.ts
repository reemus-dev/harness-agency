// Packs each package as `npm publish` would, unpacks the tarball outside this
// checkout, and checks that what a user would install is complete and runs.
// Run it after a build: `mise run check:packed`.

import {execFileSync, spawnSync} from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {formatLocalDate} from "@reemus/harness-agency-core/utils/date";
import {isRecord} from "@reemus/harness-agency-core/utils/guards";

const ROOT = path.resolve(import.meta.dirname, "..");
const PI_DIR = path.join(ROOT, "harness/pi");
const CLAUDE_DIR = path.join(ROOT, "harness/claude");
const WORKSPACE_PI = path.join(ROOT, "node_modules/.bin/pi");
const FIXTURE_MARKER = "AGENCY-FIXTURE-7Q2";
const EXECUTABLE = 0o111;

type PackedFile = {path: string; mode: number};
type Packed = {dir: string; files: PackedFile[]};

function fail(message: string): never {
  throw new Error(message);
}

function isPackedFile(value: unknown): value is PackedFile {
  return (
    isRecord(value) &&
    typeof value.path === "string" &&
    typeof value.mode === "number"
  );
}

function readManifest(packageDir: string): Record<string, unknown> {
  const manifest: unknown = JSON.parse(
    readFileSync(path.join(packageDir, "package.json"), "utf8"),
  );
  return isRecord(manifest) ? manifest : fail(`${packageDir}: bad manifest`);
}

/** Packs a package and unpacks its tarball into a new folder under `into`. */
function pack(packageDir: string, into: string): Packed {
  const report: unknown = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--pack-destination", into], {
      cwd: packageDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );
  const [entry] = isRecord(report) ? Object.values(report) : [];
  if (
    !isRecord(entry) ||
    typeof entry.filename !== "string" ||
    !Array.isArray(entry.files)
  ) {
    fail(`${packageDir}: npm pack printed an unexpected report`);
  }

  const unpacked = mkdtempSync(path.join(into, "unpacked-"));
  execFileSync("tar", [
    "-xzf",
    path.join(into, entry.filename),
    "-C",
    unpacked,
  ]);
  // Every npm tarball holds its files under `package/`.
  return {
    dir: path.join(unpacked, "package"),
    files: entry.files.filter(isPackedFile),
  };
}

function expectPacked(files: readonly PackedFile[], filePath: string) {
  const normalized = path.normalize(filePath);
  return (
    files.find((file) => file.path === normalized) ??
    fail(`${normalized} is named by a manifest but is not packed`)
  );
}

function checkPi(temp: string) {
  const {dir, files} = pack(PI_DIR, temp);
  const manifest = readManifest(dir);

  const unexpected = files.filter(
    (file) =>
      !["package.json", "README.md", "LICENSE"].includes(file.path) &&
      !/^dist\/[^/]+\.mjs$/u.test(file.path),
  );
  if (unexpected.length > 0) {
    fail(`pi packs more than its build: ${unexpected[0]?.path}`);
  }

  const bin = isRecord(manifest.bin) ? manifest.bin["pi-agency"] : undefined;
  if (typeof bin !== "string") fail("pi: no pi-agency bin");
  const cli = expectPacked(files, bin);
  if ((cli.mode & EXECUTABLE) === 0) fail(`${cli.path} is not executable`);
  if (!readFileSync(path.join(dir, bin), "utf8").startsWith("#!")) {
    fail(`${cli.path} has no shebang`);
  }

  const extensions = isRecord(manifest.pi) ? manifest.pi.extensions : undefined;
  if (!Array.isArray(extensions) || extensions.length === 0) {
    fail("pi: no extension entry");
  }
  for (const extension of extensions) {
    if (typeof extension !== "string") fail("pi: bad extension entry");
    expectPacked(files, extension);
  }

  // The unpacked CLI has no Pi beside it, so it runs only if it finds the Pi
  // that `pi` on PATH leads to.
  const piBin = path.join(temp, "bin");
  mkdirSync(piBin);
  symlinkSync(WORKSPACE_PI, path.join(piBin, "pi"));
  const runCli = (PATH: string) =>
    spawnSync(process.execPath, [path.join(dir, bin), "--help"], {
      encoding: "utf8",
      env: {...process.env, PATH, PI_PACKAGE_DIR: ""},
    });

  const found = runCli(piBin);
  if (found.status !== 0) {
    fail(`pi: the packed CLI did not run with pi on PATH: ${found.stderr}`);
  }
  const missing = runCli("");
  if (missing.status === 0 || !missing.stderr.includes("could not find Pi")) {
    fail("pi: the packed CLI did not report that Pi is missing");
  }
}

function checkClaude(temp: string) {
  const {dir, files} = pack(CLAUDE_DIR, temp);
  const expected = [
    ".claude-plugin/plugin.json",
    "LICENSE",
    "README.md",
    "dist/render.mjs",
    "hooks/hooks.json",
    "hooks/register.ts",
    "package.json",
  ];
  const packed = files.map((file) => file.path).toSorted();
  if (packed.join("\n") !== expected.join("\n")) {
    fail(`claude packs [${packed.join(", ")}], not [${expected.join(", ")}]`);
  }

  const output: unknown = JSON.parse(
    execFileSync(process.execPath, [path.join(dir, "dist/render.mjs")], {
      input: JSON.stringify({
        root: path.join(CLAUDE_DIR, "fixture"),
        model: "check",
      }),
      encoding: "utf8",
    }),
  );
  if (!isRecord(output) || !isRecord(output.sections)) {
    fail("claude: the render script printed an unexpected shape");
  }
  if (
    typeof output.preamble !== "string" ||
    !output.preamble.includes(FIXTURE_MARKER) ||
    !output.preamble.includes("project scope")
  ) {
    fail("claude: the fixture preamble lacks its partials");
  }
  if (
    output.sections.environment !==
    `- Model: check\n- Date: ${formatLocalDate(new Date())}`
  ) {
    fail("claude: the fixture section did not render");
  }
}

const temp = mkdtempSync(path.join(tmpdir(), "agency-packed-"));
try {
  checkPi(temp);
  checkClaude(temp);
} finally {
  rmSync(temp, {force: true, recursive: true});
}
