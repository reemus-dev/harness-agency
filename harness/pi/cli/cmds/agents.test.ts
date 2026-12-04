import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, expect, test, vi} from "vitest";
import {AGENCY_DIR_ENV} from "@reemus/harness-agency-core";
import {loadSubagent} from "./agents.js";

/** Holds the copy of Pi this checkout installs. */
const REPO_PI_DIR = path.resolve(
  import.meta.dirname,
  "../../../../node_modules/.bin",
);

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, {recursive: true, force: true})),
  );
});

test("a launch takes Pi's trust decision, and its trust flag, even in a folder without project config", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "agency-cli-agents-"));
  roots.push(root);
  const cwd = path.join(root, "project");
  const agencyDir = path.join(root, "agency");
  const agentDir = path.join(root, "agent");
  await mkdir(cwd);
  await mkdir(path.join(agencyDir, "agents"), {recursive: true});
  await mkdir(agentDir);
  await writeFile(path.join(agencyDir, "agents", "scout.md"), "Scout.\n");
  await writeFile(
    path.join(agencyDir, "settings.yaml"),
    "agents:\n  scout:\n    mode: subagent\n    pi.models: [{model: default, thinking: default}]\n",
  );
  await writeFile(
    path.join(agentDir, "settings.json"),
    JSON.stringify({defaultProjectTrust: "always"}),
  );
  vi.stubEnv(AGENCY_DIR_ENV, agencyDir);
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  vi.stubEnv("PATH", `${REPO_PI_DIR}${path.delimiter}${process.env.PATH}`);

  await expect(loadSubagent(cwd, "scout", [])).resolves.toMatchObject({
    projectTrusted: true,
  });
  await expect(
    loadSubagent(cwd, "scout", ["--no-approve"]),
  ).resolves.toMatchObject({projectTrusted: false});
});
