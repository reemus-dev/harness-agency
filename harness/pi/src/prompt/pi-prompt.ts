import {
  type BuildSystemPromptOptions,
  createExtensionRuntime,
  createSyntheticSourceInfo,
  type Extension,
  type ExtensionContext,
  ExtensionRunner,
  type NormalizedBuildSystemPromptOptions,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {isRecord} from "@reemus/harness-agency-core/utils/guards";

// [UNTIL] Pi exports its prompt builder. Its `before_agent_start` event is the
// only public place where the running Pi applies that builder to options a
// caller supplies. These helpers emit the event on a runner of their own, which
// belongs to no session and calls no model.

const LISTENER_NAME = "<agency-prompt>";

type PromptContext = Pick<ExtensionContext, "cwd" | "modelRegistry">;
type Listener =
  Extension["handlers"] extends Map<string, Array<infer Handler>>
    ? Handler
    : never;

/** Copies prompt options and fills the defaults Pi would. */
export async function normalizePromptOptions(
  ctx: PromptContext,
  options: BuildSystemPromptOptions,
): Promise<NormalizedBuildSystemPromptOptions> {
  return emitBeforeAgentStart(ctx, options);
}

/** Renders prompt options to the system prompt Pi would send. */
export async function renderSystemPrompt(
  ctx: PromptContext,
  options: BuildSystemPromptOptions,
): Promise<string> {
  let render: (() => unknown) | undefined;
  await emitBeforeAgentStart(ctx, options, (event) => {
    // Pi renders on read. Reading after the emit lets a render error reach
    // the caller, where the runner would swallow one thrown in a handler.
    render = () => (isRecord(event) ? event.systemPrompt : undefined);
    return Promise.resolve();
  });

  const prompt = render?.();
  if (typeof prompt !== "string") {
    throw new TypeError("Pi's before_agent_start event has no system prompt");
  }
  return prompt;
}

async function emitBeforeAgentStart(
  ctx: PromptContext,
  options: BuildSystemPromptOptions,
  listener?: Listener,
): Promise<NormalizedBuildSystemPromptOptions> {
  const extensions: Extension[] = listener
    ? [
        {
          path: LISTENER_NAME,
          resolvedPath: LISTENER_NAME,
          sourceInfo: createSyntheticSourceInfo(LISTENER_NAME, {
            source: "agency",
          }),
          handlers: new Map([["before_agent_start", [listener]]]),
          tools: new Map(),
          messageRenderers: new Map(),
          commands: new Map(),
          flags: new Map(),
          shortcuts: new Map(),
        },
      ]
    : [];
  const runner = new ExtensionRunner(
    extensions,
    createExtensionRuntime(),
    ctx.cwd,
    SessionManager.inMemory(),
    ctx.modelRegistry,
  );
  const {systemPromptOptions} = await runner.emitBeforeAgentStart(
    {messageType: "user", prompt: ""},
    options,
  );
  return systemPromptOptions;
}
