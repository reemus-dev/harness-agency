import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {Type} from "typebox";
import {afterEach, expect, test, vi} from "vitest";
import {
  contentText,
  getCurrentSystemPrompt,
  getSystemMessageText,
  type Model,
  normalizeContext,
  renderSystemMessageUpdate,
  type SystemMessage,
} from "@earendil-works/pi-ai";
import {stream as streamGoogleInteractions} from "@earendil-works/pi-ai/api/google-interactions";
import {convertResponsesMessages} from "@earendil-works/pi-ai/api/openai-responses-shared";
import {getPackageDir} from "@earendil-works/pi-coding-agent";
import type {
  AgentEndEvent,
  AgentStartEvent,
  BeforeAgentStartEvent,
  BeforeProviderRequestEvent,
  BuildSystemPromptOptions,
  ContextEventResult,
  ContextWithSystemEvent,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  SessionStartEvent,
  Skill,
  SystemPromptModel,
  ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import {loadAgencyConfig} from "@reemus/harness-agency-core";
import {
  type AgencyConfig,
  type Agent,
  PiAgentSettingsSchema,
} from "../config.js";
import {AGENCY_AGENT_ID_ENV, AGENCY_SUBAGENT_ID_ENV} from "../constants.js";
import activate from "../index.js";
import {createSubagentMode} from "../modes/subagent-activation.js";
import {
  CONTEXT_COMMAND_NAME,
  SYSTEM_PROMPT_COMMAND_NAME,
  SYSTEM_PROMPT_CURRENT_COMMAND_NAME,
  SYSTEM_PROMPT_LAST_COMMAND_NAME,
} from "./cmds/names.js";
import {measurePromptResources} from "./inspection/context-report.js";
import {readRequestContext} from "./inspection/context-request.js";
import {AgentRuntime} from "./runtime.js";

// The fake Pi below builds prompts with Pi's own builder. The installed package
// holds it on disk but does not export it.
const {
  buildSystemPrompt,
  buildSystemPromptSections,
  diffSystemPromptSections,
  normalizeBuildSystemPromptOptions,
} = (await import(
  pathToFileURL(path.join(getPackageDir(), "dist", "core", "system-prompt.js"))
    .href
)) as typeof import("@earendil-works/pi-coding-agent/dist/core/system-prompt.js");

vi.mock("@reemus/harness-agency-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@reemus/harness-agency-core")>()),
  loadAgencyConfig: vi.fn(),
}));
vi.mock("../subagent-tool/prune.js", () => ({
  pruneAgencySessions: vi.fn(async () => {}),
}));
vi.mock("./pi-defaults.js", () => ({
  readPiAgentDefaults: vi.fn(async () => {}),
}));

const tempDirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {recursive: true, force: true})),
  );
});

test("registered projection preserves history when a conditional declaration disappears", async () => {
  const f = await fixture();
  f.agent.promptTemplate = `Base
{{% if toolsSelected contains "read" %}}{{% section "catalog" %}}Policy{{% endsection %}}{{% endif %}}
{{% section "extension_section" %}}{{% endsection %}}`;
  const options = await f.prepareRun();
  const tool = f.pi.getAllTools()[0]!;
  const head: SystemMessage = {
    role: "system",
    content: "",
    sections: buildSystemPromptSections(options),
    toolsAdded: [tool],
    timestamp: 0,
  };
  const user = {role: "user", content: "Continue", timestamp: 1} as const;
  const original = structuredClone(head);
  const originalOrder = Object.keys(head.sections!);
  const first = await f.project([head, user]);
  const projectedHead = first[0] as SystemMessage;
  const declared = ["catalog", "extension_section"];
  const tail = originalOrder.filter(
    (name) => name !== "preamble" && !declared.includes(name),
  );
  expect(Object.keys(projectedHead.sections!)).toEqual([
    "preamble",
    ...declared,
    ...tail,
  ]);
  expect(projectedHead).toEqual(head);

  f.pi.setActiveTools([]);
  const next = await f.prepareRun();
  const update: SystemMessage = {
    role: "system",
    content: "Later instructions",
    sections: {
      ...diffSystemPromptSections(
        head.sections!,
        buildSystemPromptSections(next),
      ),
      new_section: "Added later",
    },
    toolsRemoved: [{name: tool.name}],
    timestamp: 2,
  };
  expect(update.sections?.catalog).toBeNull();
  const followup = await f.project([head, user, update]);
  expect(getSystemMessageText(followup[0] as SystemMessage)).toBe(
    getSystemMessageText(projectedHead),
  );
  expect(followup.slice(1)).toEqual([user, update]);
  expect(head).toEqual(original);
  expect(Object.keys(head.sections!)).toEqual(originalOrder);

  const initialText = getSystemMessageText(followup[0] as SystemMessage);
  const updateText = renderSystemMessageUpdate(update);
  await f.emit({type: "agent_start"});
  await f.emit({
    type: "before_provider_request",
    payload: {
      model: f.ctx.model!.id,
      system: [{type: "text", text: initialText}],
      messages: [
        {role: "user", content: [{type: "text", text: user.content}]},
        {role: "system", content: [{type: "text", text: updateText}]},
      ],
    },
  });
  await f.emit({type: "agent_end", messages: followup});
  await f.command(SYSTEM_PROMPT_LAST_COMMAND_NAME, "raw");
  expectOrder(f.preview().prompt, [initialText, updateText]);
});

test.each([{initialOrder: []}, {initialOrder: ["skills"]}])(
  "only successful live rendering establishes order, including $initialOrder",
  async ({initialOrder}) => {
    const f = await fixture();
    const template = `Base
{{% if toolsSelected contains "read" %}}{{% section "catalog" %}}Conditional policy{{% endsection %}}{{% endif %}}
${initialOrder.map((name) => `{{% section "${name}" %}}{{% endsection %}}`).join("\n")}`;
    f.agent.promptTemplate = template;
    await f.command(SYSTEM_PROMPT_COMMAND_NAME, `${f.agent.id} raw`);
    expect(f.preview().prompt).toContain("Conditional policy");

    f.agent.promptTemplate += "{{# unknown_variable #}}";
    await f.prepareRun();
    expect(f.notify).toHaveBeenCalledWith(expect.any(String), "error");
    f.agent.promptTemplate = template;
    f.pi.setActiveTools([]);
    await f.prepareRun();

    f.pi.setActiveTools(["read"]);
    const preview = await f.runtime.renderAgentSystemPrompt({
      ctx: f.ctx,
      agent: f.agent,
      systemPromptOptions: f.options(),
    });
    expect(preview.sectionOrder).toEqual(initialOrder);
    expect(preview.systemPromptOptions.sections.catalog).toBe(
      "Conditional policy",
    );
    await f.prepareRun();
    expect(
      (
        await f.runtime.renderAgentSystemPrompt({
          ctx: f.ctx,
          agent: f.agent,
          systemPromptOptions: f.options(),
        })
      ).sectionOrder,
    ).toEqual(initialOrder);
  },
);

test("successful reload and agent switch reset order, but a failed reload does not", async () => {
  const f = await fixture();
  await f.prepareRun();
  const order = async () =>
    (
      await f.runtime.renderAgentSystemPrompt({
        ctx: f.ctx,
        agent: f.runtime.getActiveAgent()!,
        systemPromptOptions: f.options(),
      })
    ).sectionOrder;
  const established = await order();
  const replacement = {
    ...f.agent,
    promptTemplate: `Reloaded base
{{% section "skills" %}}{{% endsection %}}
{{% section "catalog" %}}Reloaded policy{{% endsection %}}`,
  };
  f.agent.promptTemplate = replacement.promptTemplate;
  vi.mocked(loadAgencyConfig).mockRejectedValueOnce(
    new SyntaxError("Invalid fixture configuration"),
  );
  await expect(f.runtime.reload(f.ctx)).rejects.toBeInstanceOf(SyntaxError);
  expect(await order()).toEqual(established);

  vi.mocked(loadAgencyConfig).mockResolvedValue({
    ...f.config,
    agents: [replacement, f.other],
  });
  await f.runtime.reload(f.ctx);
  await f.prepareRun();
  expect(await order()).toEqual(["skills", "catalog"]);
  f.other.promptTemplate = `Switched base
{{% section "extension_section" %}}{{% endsection %}}
{{% section "catalog" %}}Switched policy{{% endsection %}}`;
  await f.runtime.setAgent({
    ctx: f.ctx,
    agent: f.other,
    persist: false,
    modelThinking: "preserve",
  });
  await f.prepareRun();
  expect(await order()).toEqual(["extension_section", "catalog"]);
  await f.runtime.restoreBaseline({ctx: f.ctx, persist: false});
  expect(
    await f.runtime.renderActiveAgentSystemPrompt({
      ctx: f.ctx,
      systemPromptOptions: f.options(),
    }),
  ).toBeUndefined();
});

test("a subagent reload that keeps the existing definition also keeps its order", async () => {
  const f = await fixture();
  const agent = {
    ...f.agent,
    settings: {...f.agent.settings, mode: "all" as const},
    promptTemplate: `Base
{{% if toolsSelected contains "read" %}}{{% section "catalog" %}}Policy{{% endsection %}}{{% endif %}}
{{% section "extension_section" %}}{{% endsection %}}`,
  };
  const config = {...f.config, agents: [agent]};
  vi.mocked(loadAgencyConfig).mockResolvedValue(config);
  const runtime = await AgentRuntime.create({
    pi: f.pi,
    ctx: f.ctx,
    mode: createSubagentMode({
      kind: "subagent",
      agentId: agent.id,
      parentSessionId: null,
      controlSocketPath: undefined,
      endFilePath: undefined,
    }),
    projectTrusted: true,
  });
  const first = await runtime.renderActiveAgentSystemPrompt({
    ctx: f.ctx,
    systemPromptOptions: f.options(),
  });
  f.pi.setActiveTools([]);
  vi.mocked(loadAgencyConfig).mockResolvedValue({...config, agents: []});
  await runtime.reload(f.ctx);
  const retained = await runtime.renderActiveAgentSystemPrompt({
    ctx: f.ctx,
    systemPromptOptions: f.options(),
  });
  expect(retained?.sectionOrder).toEqual(first?.sectionOrder);
  expect(retained?.systemPromptOptions.sections.catalog).toBeUndefined();
});

test("composition preserves native and extension content while isolating preview options", async () => {
  const f = await fixture();
  const options = f.options();
  const original = structuredClone(options);
  const rendered = await f.runtime.renderAgentSystemPrompt({
    ctx: f.ctx,
    agent: f.agent,
    systemPromptOptions: options,
  });
  expect(rendered.systemPromptOptions.sections.extension_section).toBe(
    options.sections?.extension_section,
  );
  expect(rendered.systemPromptOptions.sections.skills).toBeUndefined();
  expect(rendered.systemPromptOptions.sections.unavailable).toBeUndefined();
  expect(rendered.systemPromptOptions.contextFiles).toEqual(
    options.contextFiles,
  );
  expect(rendered.systemPromptOptions.skills.map(({name}) => name)).toEqual([
    f.skills[0]!.name,
  ]);
  expect(rendered.systemPromptOptions.selectedTools).toEqual(["read"]);

  rendered.systemPromptOptions.skills[0]!.description = "Changed preview";
  rendered.systemPromptOptions.contextFiles[0]!.content = "Changed preview";
  rendered.systemPromptOptions.sections.extension_section = "Changed preview";
  rendered.systemPromptOptions.toolGuidelines.read!.push("Changed preview");
  expect(options).toEqual(original);
  f.pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections.late_extension = "Late contribution";
  });
  const live = await f.prepareRun();
  const head: SystemMessage = {
    role: "system",
    content: "",
    sections: buildSystemPromptSections(live),
    timestamp: 0,
  };
  const projected = await f.project([head]);
  const declared = ["catalog", "extension_section", "skills", "late_extension"];
  const tail = Object.keys(head.sections!).filter(
    (name) => name !== "preamble" && !declared.includes(name),
  );
  expect(Object.keys((projected[0] as SystemMessage).sections!)).toEqual([
    "preamble",
    ...declared,
    ...tail,
  ]);
  const prompt = getCurrentSystemPrompt(projected);
  for (const marker of [
    "Agency base",
    "Section policy",
    "Other extension",
    "Appendix",
    "Project instructions",
    "Late contribution",
    f.skills[0]!.filePath,
  ]) {
    expect(prompt).toContain(marker);
  }
  expect(prompt).not.toContain(f.skills[1]!.filePath);
  const none = await f.runtime.renderAgentSystemPrompt({
    ctx: f.ctx,
    systemPromptOptions: options,
    agent: {
      ...f.other,
      settings: {...f.other.settings, skills: {base: "none"}},
    },
  });
  expect(none.systemPromptOptions.skills).toEqual([]);
});

test("resource accounting recognizes rendered catalogs and context files", async () => {
  const f = await fixture();
  f.other.settings.mode = "all";
  f.agent.promptTemplate = `Base
{{% section "skills" %}}{{# skillsXml #}}{{% endsection %}}
{{% section "subagents" %}}{{# subagentsXml #}}{{% endsection %}}`;
  const rendered = await f.runtime.renderAgentSystemPrompt({
    ctx: f.ctx,
    agent: f.agent,
    systemPromptOptions: f.options(),
  });
  const resources = measurePromptResources(
    buildSystemPrompt(rendered.systemPromptOptions),
  );
  expect(
    resources.map(({kind, children}) => ({
      kind,
      names: children.map(({label}) => label),
    })),
  ).toEqual([
    {kind: "skills", names: [f.skills[0]!.name]},
    {kind: "subagents", names: [f.other.id]},
    {kind: "context", names: [f.options().contextFiles[0]!.path]},
  ]);
  const file = f.options().contextFiles[0]!;
  expect(
    measurePromptResources(
      `<project_context_file path="${file.path}">${file.content}</project_context_file>`,
    ),
  ).toMatchObject([{kind: "context", children: [{label: file.path}]}]);
});

test("Responses capture preserves instructions around native tool additions and rejects invalid declarations", async () => {
  const f = await fixture();
  const model: Model<"openai-codex-responses"> = {
    ...f.ctx.model!,
    api: "openai-codex-responses",
  };
  const input = convertResponsesMessages(
    model,
    normalizeContext({
      messages: [
        {role: "system", content: "Base", timestamp: 0},
        {role: "user", content: "Continue", timestamp: 1},
        {
          role: "system",
          content: "Updated instructions",
          toolsAdded: f.pi.getAllTools(),
          timestamp: 2,
        },
      ],
    }),
    new Set(),
    {
      supportsMidConvoSystemMessages: true,
      supportsAdditionalTools: true,
    },
  );
  const payload = {model: model.id, input};
  expect(readRequestContext(payload, model.api)).toMatchObject({
    ok: true,
    request: {baselinePrompt: "Base", prompt: "Base\n\nUpdated instructions"},
  });
  expect(
    readRequestContext(
      {
        ...payload,
        input: [
          ...input,
          {
            type: "additional_tools",
            role: "developer",
            tools: [{type: "unsupported"}],
          },
        ],
      },
      model.api,
    ).ok,
  ).toBe(false);
});

test("Google Interactions capture reads the system instruction and function declarations", async () => {
  const f = await fixture();
  const model: Model<"google-interactions"> = {
    ...f.ctx.model!,
    api: "google-interactions",
    compat: undefined,
  };
  const tools = f.pi.getAllTools();
  // Pi exports no request builder, so stop its stream at the payload hook.
  let payload: unknown;
  const response = await streamGoogleInteractions(
    model,
    normalizeContext({
      systemPrompt: "Base",
      tools,
      messages: [
        {role: "user", content: "Continue", timestamp: 1},
        {role: "system", content: "Updated instructions", timestamp: 2},
      ],
    }),
    {
      headers: {Authorization: "Bearer fixture"},
      onPayload: (request) => {
        payload = request;
        throw new Error("Request stopped before sending");
      },
    },
  ).result();
  expect(response.errorMessage).toContain("Request stopped before sending");
  expect(readRequestContext(payload, model.api)).toMatchObject({
    ok: true,
    request: {
      baselinePrompt: "Base\n\nUpdated instructions",
      prompt: "Base\n\nUpdated instructions",
      tools: {children: tools.map((tool) => ({label: tool.name}))},
    },
  });
});

test("local previews reuse active layout, isolate inactive agents, and do not change the live selection", async () => {
  const f = await fixture();
  const modelSection = (model: SystemPromptModel) =>
    buildSystemPromptSections({cwd: f.ctx.cwd, model}).model;
  f.options().model = f.model;
  await f.prepareRun();
  f.agent.promptTemplate = `Agency base
{{% section "skills" %}}{{% endsection %}}
{{% section "extension_section" %}}{{% endsection %}}
{{% section "catalog" %}}{{% render "policy" %}}{{% endsection %}}`;
  const original = structuredClone(f.options());
  await f.command(SYSTEM_PROMPT_COMMAND_NAME, `${f.agent.id} raw`);
  expectOrder(f.preview().prompt, ["Section policy", f.skills[0]!.filePath]);
  expect(f.preview().prompt).toContain(modelSection(f.model));
  await f.command(SYSTEM_PROMPT_COMMAND_NAME, `${f.other.id} raw`);
  expectOrder(f.preview().prompt, [f.skills[0]!.filePath, "Other policy"]);
  expect(f.preview().prompt).toContain(f.skills[1]!.filePath);
  expect(f.preview().prompt).toContain(modelSection(f.otherModel));
  await f.command(CONTEXT_COMMAND_NAME);
  const report = f.notify.mock.calls.at(-1)![0];
  expect(report).toContain(f.skills[0]!.name);
  expect(report).not.toContain(f.skills[1]!.name);
  expect(f.runtime.getActiveAgent()).toBe(f.agent);
  expect(f.options()).toEqual(original);
  expect(f.sendUserMessage).not.toHaveBeenCalled();
});

test("capture serializes confirmation, blocks transformed bootstrap tools, and does not substitute an uncaptured prompt", async () => {
  const f = await fixture();
  await f.command(SYSTEM_PROMPT_CURRENT_COMMAND_NAME, "raw");
  expect(f.confirm).toHaveBeenCalled();
  expect(f.sendUserMessage).not.toHaveBeenCalled();
  expect(f.sendMessage).not.toHaveBeenCalled();

  const blocked = f.bootstrap("Captured fixture prompt");
  const confirmation = Promise.withResolvers<boolean>();
  f.confirm.mockReturnValueOnce(confirmation.promise);
  const refresh = f.command(SYSTEM_PROMPT_CURRENT_COMMAND_NAME, "raw");
  await f.command(CONTEXT_COMMAND_NAME, "capture");
  expect(f.confirm).toHaveBeenCalledTimes(2);
  expect(f.sendUserMessage).not.toHaveBeenCalled();
  confirmation.resolve(true);
  await refresh;
  expect(f.sendUserMessage).toHaveBeenCalledTimes(1);
  expect(blocked()).toContainEqual(expect.objectContaining({block: true}));
  expect(f.preview().prompt).toBe("Captured fixture prompt");
  await f.prepareRun(contentText(f.sendUserMessage.mock.calls[0]![0]));
  await f.emit({type: "agent_start"});
  expect(
    await f.emit({
      type: "tool_call",
      toolCallId: "next-call",
      toolName: "read",
      input: {path: "/fixture"},
    }),
  ).not.toContainEqual(expect.objectContaining({block: true}));
  await f.emit({type: "agent_end", messages: []});

  const count = f.sendMessage.mock.calls.length;
  await f.prepareRun();
  await f.emit({type: "agent_start"});
  await f.emit({type: "before_provider_request", payload: {unsupported: true}});
  await f.emit({type: "agent_end", messages: []});
  await f.command(SYSTEM_PROMPT_LAST_COMMAND_NAME, "raw");
  expect(f.sendMessage).toHaveBeenCalledTimes(count);
  f.bootstrap("Fresh capture before reset");
  await f.command(SYSTEM_PROMPT_CURRENT_COMMAND_NAME, "raw");
  expect(f.preview().prompt).toBe("Fresh capture before reset");
  const beforeReset = f.sendMessage.mock.calls.length;
  await f.emit({type: "session_start", reason: "resume"});
  await f.command(SYSTEM_PROMPT_LAST_COMMAND_NAME, "raw");
  expect(f.sendMessage).toHaveBeenCalledTimes(beforeReset);
});

test.each(["session change", "new activity"])(
  "refresh does not submit after %s during confirmation",
  async (change) => {
    const f = await fixture();
    const confirmation = Promise.withResolvers<boolean>();
    f.confirm.mockReturnValueOnce(confirmation.promise);
    const refresh = f.command(SYSTEM_PROMPT_CURRENT_COMMAND_NAME);
    await (change === "session change"
      ? f.emit({type: "session_start", reason: "resume"})
      : f.emit({type: "agent_start"}));
    confirmation.resolve(true);
    await refresh;
    expect(f.sendUserMessage).not.toHaveBeenCalled();
  },
);

test.each([undefined, "Opaque fixture prompt", ""])(
  "local and captured previews preserve a forced value %j",
  async (forced) => {
    const f = await fixture();
    f.options().forceSystemPrompt = forced;
    await f.command(SYSTEM_PROMPT_COMMAND_NAME, `${f.agent.id} raw`);
    if (forced === undefined) {
      expect(f.preview().prompt).toContain("Agency base");
    } else {
      expect(f.preview().prompt).toBe(forced);
    }
    const beforeCapture = f.sendMessage.mock.calls.length;
    f.bootstrap("Captured fixture prompt");
    await f.command(SYSTEM_PROMPT_CURRENT_COMMAND_NAME, "raw");
    expect(f.sendMessage.mock.calls.length).toBeGreaterThan(beforeCapture);
    expect(f.preview().prompt).toBe(forced ?? "Captured fixture prompt");
    const beforeLast = f.sendMessage.mock.calls.length;
    await f.command(SYSTEM_PROMPT_LAST_COMMAND_NAME, "raw");
    expect(f.sendMessage.mock.calls.length).toBeGreaterThan(beforeLast);
    expect(f.preview().prompt).toBe(forced ?? "Captured fixture prompt");
  },
);

test.each([
  {section: "catalog", override: false, forced: false},
  {section: "catalog", override: true, forced: false},
  {section: "project_context", override: false, forced: true},
])(
  "context attribution identifies captured $section ownership (override: $override, forced: $forced)",
  async ({section, override, forced}) => {
    const f = await fixture();
    f.agent.promptTemplate = `Agency base
{{% section "${section}" %}}{{% render "preview" %}}{{% endsection %}}`;
    await f.command(CONTEXT_COMMAND_NAME);
    expect(f.notify.mock.calls.at(-1)![0]).toContain(
      path.basename(f.previewPath),
    );
    f.agent.promptTemplate = `Agency base
{{% section "${section}" %}}{{% render "policy" %}}{{% endsection %}}`;
    f.pi.on("before_agent_start", (event) => {
      if (override)
        event.systemPromptOptions.sections[section] =
          "Override retaining Section policy text";
      if (forced)
        event.systemPromptOptions.forceSystemPrompt = `Forced prefix\n${buildSystemPrompt(event.systemPromptOptions)}\nForced suffix`;
    });
    const options = await f.prepareRun();
    await f.emit({type: "agent_start"});
    await f.emit({
      type: "before_provider_request",
      payload: {
        model: f.ctx.model!.id,
        messages: [],
        system: [{type: "text", text: buildSystemPrompt(options)}],
      },
    });
    await f.emit({type: "agent_end", messages: []});
    f.agent.promptTemplate = `Agency base
{{% section "${section}" %}}{{% render "preview" %}}{{% endsection %}}`;
    await f.command(CONTEXT_COMMAND_NAME);
    const captured = f.notify.mock.calls.at(-1)![0];
    expect(captured).not.toContain(path.basename(f.previewPath));
    if (override) expect(captured).not.toContain(path.basename(f.policyPath));
    else expect(captured).toContain(path.basename(f.policyPath));
    expect(captured).toContain("extension_section");
    expect(f.sendUserMessage).not.toHaveBeenCalled();
  },
);

function expectOrder(text: string, markers: readonly string[]) {
  let previous = -1;
  for (const marker of markers) {
    const position = text.indexOf(marker);
    expect(
      position,
      `Missing fixture marker: ${marker}`,
    ).toBeGreaterThanOrEqual(0);
    expect(position).toBeGreaterThan(previous);
    previous = position;
  }
}

type FixtureEvent =
  | SessionStartEvent
  | BeforeAgentStartEvent
  | ContextWithSystemEvent
  | AgentStartEvent
  | AgentEndEvent
  | ToolCallEvent
  | BeforeProviderRequestEvent;

async function fixture() {
  vi.stubEnv(AGENCY_AGENT_ID_ENV, "");
  vi.stubEnv(AGENCY_SUBAGENT_ID_ENV, "");
  const root = await mkdtemp(path.join(tmpdir(), "agency-system-prompt-"));
  tempDirs.push(root);
  const dir = (scope: "global" | "project") => ({
    scope,
    path: path.join(root, scope),
    agentsPath: path.join(root, scope, "agents"),
    templatesPath: path.join(root, scope, "templates"),
  });
  const projectDir = dir("project");
  await mkdir(projectDir.templatesPath, {recursive: true});
  const policyPath = path.join(projectDir.templatesPath, "policy.md");
  const previewPath = path.join(projectDir.templatesPath, "preview.md");
  await writeFile(policyPath, "Section policy");
  await writeFile(previewPath, "Preview-only policy");
  const agent: Agent = {
    id: "planner",
    path: path.join(projectDir.agentsPath, "planner.md"),
    scope: "project",
    settings: {
      mode: "primary",
      metadata: {},
      ...PiAgentSettingsSchema.parse({
        models: [{model: "default", thinking: "default"}],
        skills: {base: "none", include: ["alpha"]},
        tools: {exclude: ["grep", "bash"]},
      }),
    },
    promptTemplate: `Agency base
{{% section "catalog" %}}{{% render "policy" %}}{{% endsection %}}
{{% section "extension_section" %}}   {{% endsection %}}
{{% section "skills" %}}{{% endsection %}}
{{% section "late_extension" %}}{{% endsection %}}
{{% section "unavailable" %}}{{% endsection %}}`,
  };
  const other: Agent = {
    ...agent,
    id: "reviewer",
    path: path.join(projectDir.agentsPath, "reviewer.md"),
    settings: {
      mode: "primary",
      metadata: {},
      ...PiAgentSettingsSchema.parse({
        models: [{model: "fixture/other-model", thinking: "default"}],
        skills: {base: "all"},
        tools: {},
      }),
    },
    promptTemplate: `Other base
{{% section "skills" %}}{{% endsection %}}
{{% section "catalog" %}}Other policy{{% endsection %}}`,
  };
  const config: AgencyConfig = {
    settings: {defaultAgent: agent.id},
    agents: [agent, other],
    disabledAgents: [],
    invalidAgents: [],
    agentOverrides: [],
    dirs: [dir("global"), projectDir],
  };
  vi.mocked(loadAgencyConfig).mockResolvedValue(config);
  const skills = ["alpha", "beta"].map((name): Skill => ({
    name,
    description: `${name} skill`,
    filePath: path.join(root, "skills", name, "SKILL.md"),
    baseDir: path.join(root, "skills", name),
    sourceInfo: {
      path: path.join(root, "skills", name, "SKILL.md"),
      source: "local",
      scope: "user",
      origin: "top-level",
    },
    disableModelInvocation: false,
  }));
  const rawOptions: BuildSystemPromptOptions = {
    cwd: root,
    customPrompt: "Prior base",
    appendSystemPrompt: "Appendix",
    contextFiles: [
      {path: path.join(root, "AGENTS.md"), content: "Project instructions"},
    ],
    skills,
    sections: {
      unlisted_a: "First unlisted",
      extension_section: "Other extension",
      unlisted_b: "Last unlisted",
    },
    toolGuidelines: {read: ["Read carefully"]},
  };
  const baseOptions = normalizeBuildSystemPromptOptions(rawOptions);
  let options = baseOptions;
  let activeTools = ["read", "grep", "bash"];
  const on = vi.fn();
  const registerCommand = vi.fn<ExtensionAPI["registerCommand"]>();
  const sendMessage = vi.fn<ExtensionAPI["sendMessage"]>();
  const sendUserMessage = vi.fn<ExtensionAPI["sendUserMessage"]>();
  const pi = {
    on,
    registerCommand,
    sendMessage,
    sendUserMessage,
    registerTool: vi.fn(),
    registerShortcut: vi.fn(),
    registerMessageRenderer: vi.fn(),
    appendEntry: vi.fn(),
    getActiveTools: () => [...activeTools],
    setActiveTools: (names: string[]) => {
      activeTools = [...names];
    },
    getAllTools: () =>
      ["read", "grep", "bash"].map((name) => ({
        name,
        description: `${name} tool`,
        parameters: Type.Object({}),
      })),
    getThinkingLevel: () => "medium",
    setThinkingLevel: vi.fn(),
    setModel: vi.fn(async () => true),
  } as unknown as ExtensionAPI;
  const model: Model<"anthropic-messages"> = {
    id: "fixture-model",
    provider: "fixture",
    name: "Fixture model",
    api: "anthropic-messages",
    baseUrl: "https://example.test",
    reasoning: false,
    input: ["text"],
    cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
    contextWindow: 4096,
    maxTokens: 1024,
  };
  const otherModel: Model<"anthropic-messages"> = {
    ...model,
    id: "other-model",
    name: "Other model",
  };
  const notify = vi.fn<ExtensionCommandContext["ui"]["notify"]>();
  const confirm = vi.fn(async () => false);
  let active = false;
  const idleWaiters: (() => void)[] = [];
  const ctx = {
    cwd: root,
    model,
    modelRegistry: {getAll: () => [model, otherModel]},
    sessionManager: {getBranch: () => []},
    isIdle: () => !active,
    isProjectTrusted: () => true,
    waitForIdle: async () => {
      if (active)
        await new Promise<void>((resolve) => idleWaiters.push(resolve));
    },
    getSystemPromptOptions: () => baseOptions,
    getSystemPrompt: () => "Unprojected fixture fallback",
    ui: {
      notify,
      confirm,
      setStatus: vi.fn(),
      theme: {
        appearance: "dark",
        fg: (_color: string, text: string) => text,
        bold: (text: string) => text,
        style: (text: string) => text,
      },
    },
  } as unknown as ExtensionCommandContext;
  const lifecycleCtx = {...ctx, getSystemPromptOptions: undefined};
  const emit = async (event: FixtureEvent) => {
    if (event.type === "agent_start") active = true;
    const results: unknown[] = [];
    for (const [name, registeredHandler] of on.mock.calls) {
      if (name !== event.type) continue;
      const handler = registeredHandler as (
        event: FixtureEvent,
        ctx: ExtensionContext,
      ) => unknown;
      const result = await handler(event, lifecycleCtx);
      results.push(result);
      const messages = (result as ContextEventResult | undefined)?.messages;
      if (event.type === "context_with_system" && messages) {
        event.messages = messages;
      }
    }
    if (event.type === "agent_end") {
      active = false;
      for (const resolve of idleWaiters.splice(0)) resolve();
    }
    return results;
  };
  const createRuntime = vi.spyOn(AgentRuntime, "create");
  activate(pi);
  await emit({type: "session_start", reason: "resume"});
  const runtime: AgentRuntime = await createRuntime.mock.results[0]!.value;
  const prepareRun = async (prompt = "Continue") => {
    options = normalizeBuildSystemPromptOptions(baseOptions);
    await emit({
      type: "before_agent_start",
      messageType: "user",
      prompt,
      systemPrompt: "Prior fixture prompt",
      systemPromptOptions: options,
    });
    return options;
  };
  const project = async (messages: ContextWithSystemEvent["messages"]) => {
    const event: ContextWithSystemEvent = {
      type: "context_with_system",
      messages,
    };
    await emit(event);
    return event.messages;
  };
  const command = async (name: string, args = "") => {
    const definition = registerCommand.mock.calls.find(
      ([registered]) => registered === name,
    )?.[1];
    expect(definition).toBeDefined();
    await definition!.handler(args, ctx);
  };
  const preview = () =>
    sendMessage.mock.calls.at(-1)![0].details as {
      prompt: string;
      subheader?: string;
    };
  const bootstrap = (promptText: string) => {
    confirm.mockResolvedValue(true);
    let blocked: unknown[] = [];
    sendUserMessage.mockImplementation((prompt) => {
      void (async () => {
        // Pi input hooks can transform extension-submitted messages.
        await prepareRun(`Transformed input:\n${contentText(prompt)}`);
        await emit({type: "agent_start"});
        blocked = await emit({
          type: "tool_call",
          toolCallId: "bootstrap-call",
          toolName: "read",
          input: {path: "/fixture"},
        });
        await emit({
          type: "before_provider_request",
          payload: {
            model: model.id,
            messages: [],
            system: [
              {type: "text", text: options.forceSystemPrompt ?? promptText},
            ],
          },
        });
        await emit({type: "agent_end", messages: []});
      })();
    });
    return () => blocked;
  };
  return {
    pi,
    ctx,
    runtime,
    config,
    agent,
    other,
    model,
    otherModel,
    skills,
    policyPath,
    previewPath,
    notify,
    confirm,
    sendMessage,
    sendUserMessage,
    emit,
    prepareRun,
    project,
    command,
    preview,
    bootstrap,
    options: () => baseOptions,
  };
}
