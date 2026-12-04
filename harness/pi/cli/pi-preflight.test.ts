import {chmod, mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, expect, test, vi} from "vitest";
import {
  piPreflight,
  PREFLIGHT_REPLY_FD,
  PREFLIGHT_REQUEST_ENV,
  type PreflightRequest,
} from "./pi-preflight.js";

const AGENCY_EXTENSION_PATH = "/tmp/agency";
/** Holds the copy of Pi this checkout installs. */
const REPO_PI_DIR = path.resolve(
  import.meta.dirname,
  "../../../node_modules/.bin",
);
const BASE = {
  cwd: "/tmp/project",
  agencyExtensionPath: AGENCY_EXTENSION_PATH,
  flags: [],
  projectTrusted: true,
};
const WITH_FLAGS: PreflightRequest = {
  ...BASE,
  selection: {base: "default"},
  piArgs: ["--thinking", "high"],
};

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

test("answers without Pi when there are no extra flags and no exclusions", async () => {
  vi.stubEnv("PATH", "");

  await expect(
    piPreflight({...BASE, selection: {base: "none"}, piArgs: []}),
  ).resolves.toEqual({
    extensions: {argv: ["--no-extensions", "-e", AGENCY_EXTENSION_PATH]},
  });
});

test("asks the pi on PATH and returns its answer", async () => {
  const answer = {
    thinking: "high",
    extensions: {argv: ["--no-extensions"], trustFlag: "--approve"},
  };
  const pi = await fakePi(`
    printf '%s' "$${PREFLIGHT_REQUEST_ENV}" > "$0.request"
    printf '%s\\n' "$@" > "$0.args"
    printf '%s' '${JSON.stringify({ok: true, ...answer})}' >&${PREFLIGHT_REPLY_FD}
  `);
  const request: PreflightRequest = {
    ...WITH_FLAGS,
    selection: {base: "default", exclude: ["builtin:mcp"]},
  };

  await expect(piPreflight(request)).resolves.toEqual(answer);

  expect(JSON.parse(await readFile(`${pi}.request`, "utf8"))).toEqual({
    kind: "launch",
    ...request,
  });
  const args = (await readFile(`${pi}.args`, "utf8")).trim().split("\n");
  expect(args).toContain("--no-extensions");
  expect(args.slice(-2)).toEqual([
    "-e",
    path.join(import.meta.dirname, "pi-preflight-helper.ts"),
  ]);
});

test("gives the child the trust decision of the caller's flags", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "agency-preflight-"));
  tempDirs.push(root);
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const projectExtension = path.join(cwd, ".pi", "extensions", "project.ts");
  await mkdir(path.dirname(projectExtension), {recursive: true});
  await mkdir(agentDir);
  await writeFile(projectExtension, "export default () => {};");
  await writeFile(
    path.join(agentDir, "settings.json"),
    JSON.stringify({defaultProjectTrust: "always"}),
  );
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  vi.stubEnv("PATH", `${REPO_PI_DIR}${path.delimiter}${process.env.PATH}`);

  const {extensions} = await piPreflight({
    cwd,
    agencyExtensionPath: AGENCY_EXTENSION_PATH,
    selection: {base: "default", exclude: ["builtin:mcp"]},
    flags: [],
    piArgs: ["--no-approve"],
    projectTrusted: true,
  });

  expect(extensions.trustFlag).toBe("--no-approve");
  expect(extensions.argv.join(" ")).not.toContain(projectExtension);
});

test("rejects with the reason Pi gives", async () => {
  await fakePi(`
    printf '%s' '{"ok":false,"message":"Invalid Pi flags: nope"}' >&${PREFLIGHT_REPLY_FD}
  `);

  await expect(piPreflight(WITH_FLAGS)).rejects.toThrow(
    "Invalid Pi flags: nope",
  );
});

test("reports a pi that exits without answering, with what it printed", async () => {
  await fakePi(`
    echo "Extension path does not exist" >&2
    exit 1
  `);

  await expect(piPreflight(WITH_FLAGS)).rejects.toThrow(
    /exited with code 1 before it answered[^]*Extension path does not exist/u,
  );
});

test("reports that pi is not on PATH", async () => {
  vi.stubEnv("PATH", "");

  await expect(piPreflight(WITH_FLAGS)).rejects.toThrow("Could not run `pi`");
});

/** Puts a shell script named `pi` first on PATH and returns its path. */
async function fakePi(body: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "agency-preflight-"));
  tempDirs.push(dir);

  const pi = path.join(dir, "pi");
  await writeFile(pi, `#!/bin/sh\n${body}\n`);
  await chmod(pi, 0o755);
  vi.stubEnv("PATH", `${dir}${path.delimiter}/usr/bin${path.delimiter}/bin`);
  return pi;
}
