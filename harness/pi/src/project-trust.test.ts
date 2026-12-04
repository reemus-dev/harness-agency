import {mkdir, mkdtemp, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach, expect, test, vi} from "vitest";
import {
  type ExtensionContext,
  ProjectTrustStore,
} from "@earendil-works/pi-coding-agent";
import {AGENCY_PROJECT_TRUST_ENV} from "./constants.js";
import {projectTrustEnv} from "./project-trust-env.js";
import {sessionProjectTrusted} from "./project-trust.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, {recursive: true, force: true})),
  );
});

test.each([
  {
    label: "Pi trusts a folder it found nothing to protect in",
    piTrusted: true,
    expected: false,
  },
  {
    label: "a saved approval",
    piTrusted: true,
    saved: true,
    expected: true,
  },
  {
    label: "defaultProjectTrust always",
    piTrusted: true,
    policy: "always",
    expected: true,
  },
  {
    label: "Pi's own approval of a folder it protects",
    piTrusted: true,
    protectedResource: true,
    expected: true,
  },
  {
    label: "Pi's denial over a saved approval",
    piTrusted: false,
    saved: true,
    expected: false,
  },
  {
    label: "an explicit --approve over Pi's denial",
    piTrusted: false,
    argv: ["--approve"],
    expected: true,
  },
  {
    label: "an explicit --no-approve over a saved approval",
    piTrusted: true,
    saved: true,
    argv: ["--no-approve"],
    expected: false,
  },
  {
    label: "a decision recorded for this folder",
    piTrusted: false,
    recorded: "same folder",
    expected: true,
  },
  {
    label: "a recorded decision a starting primary session does not follow",
    piTrusted: false,
    recorded: "same folder",
    followRecord: false,
    expected: false,
  },
  {
    label: "a decision made for another folder",
    piTrusted: true,
    recorded: "other folder",
    expected: false,
  },
])(
  "reads a project's Agency config after $label: $expected",
  async ({
    piTrusted,
    saved,
    policy,
    protectedResource,
    recorded,
    argv = [],
    followRecord = true,
    expected,
  }) => {
    const root = await realpath(
      await mkdtemp(path.join(tmpdir(), "ag-trust-")),
    );
    roots.push(root);
    const cwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    await mkdir(path.join(cwd, ".agents", "agency"), {recursive: true});
    await mkdir(agentDir);
    await writeFile(
      path.join(agentDir, "settings.json"),
      JSON.stringify({defaultProjectTrust: policy ?? "ask"}),
    );
    if (protectedResource) {
      await mkdir(path.join(cwd, ".pi"));
      await writeFile(path.join(cwd, ".pi", "settings.json"), "{}");
    }
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    // Restored after the test, since the decision is recorded there.
    vi.stubEnv(AGENCY_PROJECT_TRUST_ENV, "");
    if (saved !== undefined) new ProjectTrustStore(agentDir).set(cwd, saved);
    if (recorded) {
      const folder = recorded === "same folder" ? cwd : root;
      vi.stubEnv(AGENCY_PROJECT_TRUST_ENV, projectTrustEnv(folder, true));
    }

    const ctx = {cwd, isProjectTrusted: () => piTrusted};

    expect(
      sessionProjectTrusted(ctx as ExtensionContext, {argv, followRecord}),
    ).toBe(expected);
  },
);
