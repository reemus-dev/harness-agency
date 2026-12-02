import {expect, test} from "claude-code/testing";

const ENGINE_SECTIONS = [
  {id: "intro", scope: "shared", text: "Engine intro"},
  {id: "memory", scope: "session", text: "Engine memory"},
] as const;
const COMPOSE = {
  model: "test-model",
  promptModel: "test-model",
  surfaces: [],
  tools: [],
  outputStyle: null,
  traits: [],
} as const;
const PROJECT = "/project";
const AGENT = {id: "fixture", name: null};

/** What `$.process.run` resolves once the script exits. */
function exited(exitCode: number, output: {stdout?: string; stderr?: string}) {
  return {
    value: {
      exitCode,
      stdout: output.stdout ?? "",
      stderr: output.stderr ?? "",
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  };
}

test("sends the composed sections and applies the arrangement the script answers", async ($, on) => {
  const runs: {argv: readonly string[]; stdin: string | undefined}[] = [];
  on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
  on("session.root", () => ({value: PROJECT}));
  on("process.run", (_, e) => {
    runs.push({argv: e.argv, stdin: e.init?.stdin});
    return exited(0, {
      stdout: JSON.stringify({
        agent: AGENT,
        sections: [
          {id: "agency:text:1", scope: "shared", text: "Agent text"},
          {id: "memory", scope: "shared"},
          {id: "agency:environment", scope: "session", text: "Agent section"},
        ],
      }),
    });
  });

  const composed = await $.prompt.compose(COMPOSE);

  expect(composed.sections).toEqual([
    {id: "agency:text:1", scope: "shared", text: "Agent text"},
    {id: "memory", scope: "shared", text: "Engine memory"},
    {id: "agency:environment", scope: "session", text: "Agent section"},
  ]);
  expect(runs).toHaveLength(1);
  expect(runs[0]?.argv[0]).toBe("node");
  expect(runs[0]?.argv[1]).toMatch(/\/dist\/script\.mjs$/u);
  expect(JSON.parse(runs[0]?.stdin ?? "")).toEqual({
    command: "render",
    cwd: PROJECT,
    model: COMPOSE.model,
    sections: [
      {id: "intro", scope: "shared"},
      {id: "memory", scope: "session"},
    ],
  });
});

test("a failed render shows its reason and leaves the prompt as composed", async ($, on) => {
  const toasts: string[] = [];
  on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
  on("session.root", () => ({value: PROJECT}));
  on("process.run", () =>
    exited(1, {stderr: "claude_cache_boundary appears twice\n"}),
  );
  on("ui.toast", (_, e) => {
    toasts.push(e.text);
    return {value: undefined};
  });

  const composed = await $.prompt.compose(COMPOSE);

  expect(composed.sections).toEqual(ENGINE_SECTIONS);
  expect(toasts).toEqual([
    "Agency left the system prompt unchanged: claude_cache_boundary appears twice",
  ]);
});

test("output that is not the answer's shape counts as a failed render", async ($, on) => {
  const toasts: string[] = [];
  on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
  on("session.root", () => ({value: PROJECT}));
  on("process.run", () =>
    exited(0, {stdout: JSON.stringify({agent: AGENT, sections: [{id: 1}]})}),
  );
  on("ui.toast", (_, e) => {
    toasts.push(e.text);
    return {value: undefined};
  });

  const composed = await $.prompt.compose(COMPOSE);

  expect(composed.sections).toEqual(ENGINE_SECTIONS);
  expect(toasts).toHaveLength(1);
});

test("a teammate's prompt is left as composed, without a render", async ($, on) => {
  let runs = 0;
  on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
  on("session.root", () => ({value: PROJECT}));
  on("process.run", () => {
    runs += 1;
    return exited(0, {});
  });

  const composed = await $.prompt.compose({...COMPOSE, traits: ["teammate"]});

  expect(composed.sections).toEqual(ENGINE_SECTIONS);
  expect(runs).toBe(0);
});

test("with no default agent the prompt is left as composed, without a notice", async ($, on) => {
  const toasts: string[] = [];
  on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
  on("session.root", () => ({value: PROJECT}));
  on("process.run", () => exited(0, {stdout: JSON.stringify({agent: null})}));
  on("ui.toast", (_, e) => {
    toasts.push(e.text);
    return {value: undefined};
  });

  const composed = await $.prompt.compose(COMPOSE);

  expect(composed.sections).toEqual(ENGINE_SECTIONS);
  expect(toasts).toEqual([]);
});
