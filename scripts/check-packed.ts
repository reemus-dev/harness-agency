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
  writeFileSync,
} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {formatLocalDate} from "@reemus/harness-agency-core/utils/date";
import {isRecord} from "@reemus/harness-agency-core/utils/guards";
import {RELOAD_COMMAND_NAME} from "../harness/pi/src/session/cmds/names.ts";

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

  const docs = [
    "package.json",
    "README.md",
    "LICENSE",
    "CHANGELOG.md",
    "THIRD_PARTY_LICENSES.md",
  ];
  for (const doc of docs) expectPacked(files, doc);
  const unexpected = files.filter(
    (file) =>
      !docs.includes(file.path) && !/^dist\/[^/]+\.mjs$/u.test(file.path),
  );
  if (unexpected.length > 0) {
    fail(`pi packs more than its build and docs: ${unexpected[0]?.path}`);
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

  // Unpacked outside the checkout, the CLI has no Pi beside it. With none on
  // PATH either, it still runs every command that needs no Pi.
  const cliPath = path.join(dir, bin);
  const help = spawnSync(process.execPath, [cliPath, "--help"], {
    encoding: "utf8",
    env: {...process.env, PATH: ""},
  });
  if (help.status !== 0) {
    fail(`pi: the packed CLI did not run without Pi: ${help.stderr}`);
  }

  // A launch with extra Pi flags asks the pi on PATH, which loads the packed
  // helper. Pi's parser rejects a flag that Agency controls, so nothing starts.
  const home = path.join(temp, "home");
  const agencyDir = path.join(home, ".agents", "agency");
  mkdirSync(path.join(agencyDir, "agents"), {recursive: true});
  writeFileSync(
    path.join(agencyDir, "settings.yaml"),
    "agents:\n  probe:\n    mode: subagent\n    pi.models: [{model: default, thinking: default}]\n",
  );
  writeFileSync(path.join(agencyDir, "agents", "probe.md"), "Probe\n");
  const piBin = path.join(temp, "bin");
  mkdirSync(piBin);
  symlinkSync(WORKSPACE_PI, path.join(piBin, "pi"));

  const launch = spawnSync(
    process.execPath,
    [cliPath, "start", "probe", "prompt", "--", "--session", "other.jsonl"],
    {
      cwd: home,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: home,
        AGENCY_DIR: agencyDir,
        // Pi's own command needs node for its shebang.
        PATH: [piBin, path.dirname(process.execPath)].join(path.delimiter),
      },
    },
  );
  if (
    launch.status !== 1 ||
    !launch.stderr.includes("Agency controls --session")
  ) {
    fail(
      `pi: the packed CLI did not get Pi's answer on extra flags: ${launch.stderr}`,
    );
  }

  // Pi loads the unpacked package as it loads an installed one, with no copy of
  // Pi's packages beside it, and lists the commands it registered.
  const rpc = spawnSync(
    WORKSPACE_PI,
    ["--mode", "rpc", "--no-session", "--no-extensions", "-e", dir],
    {
      cwd: home,
      encoding: "utf8",
      input: `${JSON.stringify({id: "commands", type: "get_commands"})}\n`,
      env: {...process.env, HOME: home, AGENCY_DIR: agencyDir, PI_OFFLINE: "1"},
    },
  );
  const commands = rpc.stdout
    .split("\n")
    .map((line): unknown => (line.startsWith("{") ? JSON.parse(line) : null))
    .find((reply) => isRecord(reply) && reply.id === "commands");
  if (
    !isRecord(commands) ||
    !isRecord(commands.data) ||
    !Array.isArray(commands.data.commands) ||
    !commands.data.commands.some(
      (command: unknown) =>
        isRecord(command) && command.name === RELOAD_COMMAND_NAME,
    )
  ) {
    fail(`pi: Pi did not load the packed extension: ${rpc.stderr}`);
  }
}

function checkClaude(temp: string) {
  const {dir, files} = pack(CLAUDE_DIR, temp);
  const expected = [
    ".claude-plugin/plugin.json",
    "CHANGELOG.md",
    "LICENSE",
    "README.md",
    "THIRD_PARTY_LICENSES.md",
    "dist/script.mjs",
    "hooks/hooks.json",
    "hooks/register.ts",
    "package.json",
    "types/index.d.ts",
  ];
  const packed = files.map((file) => file.path).toSorted();
  if (packed.join("\n") !== expected.join("\n")) {
    fail(`claude packs [${packed.join(", ")}], not [${expected.join(", ")}]`);
  }

  const fixture = path.join(CLAUDE_DIR, "fixture");
  const output: unknown = JSON.parse(
    execFileSync(process.execPath, [path.join(dir, "dist/script.mjs")], {
      input: JSON.stringify({
        command: "render",
        cwd: path.join(fixture, "project"),
        model: "check",
        sections: [{id: "memory", scope: "session"}],
      }),
      encoding: "utf8",
      env: {...process.env, AGENCY_DIR: path.join(fixture, "agency")},
    }),
  );
  if (!isRecord(output) || !Array.isArray(output.sections)) {
    fail("claude: the script printed an unexpected shape");
  }
  const sections: unknown[] = output.sections;
  const [memory, text, environment] = sections;
  if (!isRecord(memory) || memory.id !== "memory" || "text" in memory) {
    fail("claude: the given section does not open the fixture prompt");
  }
  if (
    !isRecord(text) ||
    typeof text.text !== "string" ||
    !text.text.includes(FIXTURE_MARKER) ||
    !text.text.includes("project scope")
  ) {
    fail("claude: the fixture text lacks its partials");
  }
  if (
    !isRecord(environment) ||
    environment.text !==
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
