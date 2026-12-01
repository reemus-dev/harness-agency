// Checks what each package would publish, and that its built files run.
// Run it after a build: `mise run check:packed`.

import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const PI_DIR = path.join(ROOT, "packages/pi");
const CLAUDE_DIR = path.join(ROOT, "packages/claude");
const FIXTURE_MARKER = "AGENCY-FIXTURE-7Q2";
const EXECUTABLE = 0o111;

type PackedFile = {path: string; mode: number};

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

/** The files `npm pack` would put in the package's tarball. */
function packedFiles(packageDir: string): PackedFile[] {
  const report: unknown = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json"], {
      cwd: packageDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );
  const [entry] = isRecord(report) ? Object.values(report) : [];
  if (!isRecord(entry) || !Array.isArray(entry.files)) {
    fail(`${packageDir}: npm pack printed an unexpected report`);
  }
  return entry.files.filter(isPackedFile);
}

function expectPacked(files: readonly PackedFile[], filePath: string) {
  const normalized = path.normalize(filePath);
  return (
    files.find((file) => file.path === normalized) ??
    fail(`${normalized} is named by a manifest but is not packed`)
  );
}

function checkPi() {
  const manifest = readManifest(PI_DIR);
  const files = packedFiles(PI_DIR);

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
  if (!readFileSync(path.join(PI_DIR, bin), "utf8").startsWith("#!")) {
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

  execFileSync(process.execPath, [path.join(PI_DIR, bin), "--help"], {
    stdio: "ignore",
  });
}

function checkClaude() {
  const files = packedFiles(CLAUDE_DIR);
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
    execFileSync(process.execPath, [path.join(CLAUDE_DIR, "dist/render.mjs")], {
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
  if (output.sections.environment !== "- Model: check\n- Date: " + today()) {
    fail("claude: the fixture section did not render");
  }
}

function today() {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

checkPi();
checkClaude();
