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

for (const [name, answer] of [
  ["a section", {agent: AGENT, sections: [{id: 1}]}],
  ["an agent", {agent: {}, sections: [{id: "memory", scope: "shared"}]}],
] as const) {
  test(`${name} that is not the answer's shape counts as a failed render`, async ($, on) => {
    const toasts: string[] = [];
    on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
    on("session.root", () => ({value: PROJECT}));
    on("process.run", () => exited(0, {stdout: JSON.stringify(answer)}));
    on("ui.toast", (_, e) => {
      toasts.push(e.text);
      return {value: undefined};
    });

    const composed = await $.prompt.compose(COMPOSE);

    expect(composed.sections).toEqual(ENGINE_SECTIONS);
    expect(toasts).toHaveLength(1);
  });
}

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

// ─── The Status Line ───

test("the status line opens with the agent's name and keeps its first row's width", async ($, on) => {
  const drawn: (string | null)[] = [];
  on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
  on("session.root", () => ({value: PROJECT}));
  on("process.run", () =>
    exited(0, {
      stdout: JSON.stringify({
        agent: {id: "fixture", name: "Fixture"},
        sections: [],
      }),
    }),
  );
  on("ui.render", {component: "StatusLine"}, (engine, e) => {
    drawn.push(e.props.text);
    return engine.ui.resolve(e).Box({});
  });
  const row = `left${" ".repeat(20)}right`;

  await $.prompt.compose(COMPOSE);
  const ui = await $.ui.mount({
    plugin: "agency",
    surface: "terminal",
    component: "StatusLine",
    props: {
      text: `${row}\nsecond row`,
      isManaged: false,
      isWorking: false,
      maxRows: 5,
      columns: row.length,
    },
  });

  const [first, second] = withoutStyles(drawn[0] ?? "").split("\n");
  expect(first).toBe(`Fixture · left${" ".repeat(10)}right`);
  expect(first).toHaveLength(row.length);
  expect(second).toBe("second row");
  await ui.unmount();
});

test("with no status command the status line is the agent's name", async ($, on) => {
  const drawn: (string | null)[] = [];
  on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
  on("session.root", () => ({value: PROJECT}));
  on("process.run", () =>
    exited(0, {stdout: JSON.stringify({agent: AGENT, sections: []})}),
  );
  on("ui.render", {component: "StatusLine"}, (engine, e) => {
    drawn.push(e.props.text);
    return engine.ui.resolve(e).Box({});
  });

  await $.prompt.compose(COMPOSE);
  const ui = await $.ui.mount({
    plugin: "agency",
    surface: "terminal",
    component: "StatusLine",
    props: {
      text: null,
      isManaged: false,
      isWorking: false,
      maxRows: 5,
      columns: 80,
    },
  });

  expect(drawn.map((text) => withoutStyles(text ?? ""))).toEqual([AGENT.id]);
  await ui.unmount();
});

test("the label follows the prompts Claude Code sends, not a preview", async ($, on) => {
  let answer = exited(0, {
    stdout: JSON.stringify({agent: AGENT, sections: []}),
  });
  on("prompt.compose", () => ({sections: ENGINE_SECTIONS}));
  on("session.root", () => ({value: PROJECT}));
  on("process.run", () => answer);
  on("ui.toast", () => ({value: undefined}));
  on("ui.render", {component: "StatusLine"}, (engine, e) =>
    engine.ui.resolve(e).Text({children: withoutStyles(e.props.text ?? "")}),
  );
  const statusLine = async () => {
    const ui = await $.ui.mount({
      plugin: "agency",
      surface: "terminal",
      component: "StatusLine",
      props: {
        text: "row",
        isManaged: false,
        isWorking: false,
        maxRows: 5,
        columns: 80,
      },
    });
    const text = (await ui.find({type: "Text"}))?.text;
    await ui.unmount();
    return text;
  };

  await $.prompt.compose(COMPOSE);
  expect(await statusLine()).toBe(`${AGENT.id} · row`);

  // What `/context` asks for is a preview of another agent, and sends nothing.
  answer = exited(0, {
    stdout: JSON.stringify({agent: {id: "other", name: null}, sections: []}),
  });
  await $.prompt.compose({...COMPOSE, traits: ["analysis"]});
  expect(await statusLine()).toBe(`${AGENT.id} · row`);

  // A prompt left as Claude Code composed it has no agent.
  answer = exited(1, {stderr: "broken agent\n"});
  await $.prompt.compose(COMPOSE);
  expect(await statusLine()).toBe("row");
});

function withoutStyles(text: string) {
  // eslint-disable-next-line no-control-regex
  return text.replaceAll(/\u001B\[\d+m/gu, "");
}

// ─── The Row /ag-prompt Prints ───

const REPORT = {summary: "Agent: fixture", prompt: "## Sent\n\nPrompt text"};
const REPORT_ROW = {
  command: "ag-prompt",
  args: "",
  text: `${REPORT.summary}\n\n---\n\n${REPORT.prompt}`,
  isErrored: false,
};

test("a report row opens and closes on a press, the prompt's text closed at first", async ($) => {
  for (const surface of ["terminal", "desktop"] as const) {
    const ui = await $.ui.mount({
      plugin: "agency",
      surface,
      component: "CommandOutput",
      props: REPORT_ROW,
      viewport: {columns: 100, rows: 40, isFullscreen: true},
    });
    const shown = async () =>
      (await ui.findAll({type: "Markdown"})).map((element) => element.text);

    expect(await shown()).toEqual([REPORT.summary]);

    const promptButton = await ui.find({type: "Button", text: "Prompt text"});
    await ui.press({key: promptButton?.key ?? ""});
    expect(await shown()).toEqual([REPORT.summary, REPORT.prompt]);

    const reportButton = await ui.find({type: "Button", text: "System prompt"});
    await ui.press({key: reportButton?.key ?? ""});
    expect(await shown()).toEqual([]);

    await ui.unmount();
  }
});

test("where the terminal reports no click, a report row is the engine's, whole", async ($, on) => {
  on("ui.render", {component: "CommandOutput"}, (engine, e) =>
    engine.ui.resolve(e).Text({children: "engine row"}),
  );

  const ui = await $.ui.mount({
    plugin: "agency",
    surface: "terminal",
    component: "CommandOutput",
    props: REPORT_ROW,
    viewport: {columns: 100, rows: 40, isFullscreen: false},
  });

  expect(await ui.find({type: "Button"})).toBeUndefined();
  expect((await ui.find({type: "Text"}))?.text).toBe("engine row");
  await ui.unmount();
});
