import {expect, test} from "claude-code/testing";

const OPTIONS = {root: "/agency"};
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

/** What `$.process.run` resolves once the render script exits. */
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

test(
  "adds the rendered preamble and sections after the engine's own",
  {options: OPTIONS},
  async ($, on) => {
    const runs: {argv: readonly string[]; stdin: string | undefined}[] = [];
    on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
    on("process.run", (_, e) => {
      runs.push({argv: e.argv, stdin: e.init?.stdin});
      return exited(0, {
        stdout: JSON.stringify({
          preamble: "Agent preamble",
          sections: {environment: "Agent environment", empty: ""},
        }),
      });
    });

    const composed = await $.prompt.compose(COMPOSE);

    expect(composed.sections).toEqual([
      ...ENGINE_SECTIONS,
      {id: "agency:preamble", scope: "session", text: "Agent preamble"},
      {id: "agency:environment", scope: "session", text: "Agent environment"},
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.argv[0]).toBe("node");
    expect(runs[0]?.argv[1]).toMatch(/\/dist\/render\.mjs$/u);
    expect(runs[0]?.stdin).toBe(
      JSON.stringify({root: OPTIONS.root, model: COMPOSE.model}),
    );
  },
);

test(
  "a failed render shows its reason and leaves the prompt as composed",
  {options: OPTIONS},
  async ($, on) => {
    const toasts: string[] = [];
    on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
    on("process.run", () => exited(1, {stderr: "No defaultAgent set\n"}));
    on("ui.toast", (_, e) => {
      toasts.push(e.text);
      return {value: undefined};
    });

    const composed = await $.prompt.compose(COMPOSE);

    expect(composed.sections).toEqual(ENGINE_SECTIONS);
    expect(toasts).toEqual([
      "Agency did not add its agent prompt: No defaultAgent set",
    ]);
  },
);

test(
  "output that is not the rendered shape counts as a failed render",
  {options: OPTIONS},
  async ($, on) => {
    const toasts: string[] = [];
    on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
    on("process.run", () => exited(0, {stdout: JSON.stringify({preamble: 1})}));
    on("ui.toast", (_, e) => {
      toasts.push(e.text);
      return {value: undefined};
    });

    const composed = await $.prompt.compose(COMPOSE);

    expect(composed.sections).toEqual(ENGINE_SECTIONS);
    expect(toasts).toHaveLength(1);
  },
);

test(
  "a teammate's prompt is left as composed, without a render",
  {options: OPTIONS},
  async ($, on) => {
    let runs = 0;
    on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
    on("process.run", () => {
      runs += 1;
      return exited(0, {});
    });

    const composed = await $.prompt.compose({...COMPOSE, traits: ["teammate"]});

    expect(composed.sections).toEqual(ENGINE_SECTIONS);
    expect(runs).toBe(0);
  },
);

test("without a root the mod runs nothing and changes nothing", async ($, on) => {
  let runs = 0;
  on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
  on("process.run", () => {
    runs += 1;
    return exited(0, {});
  });

  const composed = await $.prompt.compose(COMPOSE);

  expect(composed.sections).toEqual(ENGINE_SECTIONS);
  expect(runs).toBe(0);
});
