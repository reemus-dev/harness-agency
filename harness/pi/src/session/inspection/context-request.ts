import {z} from "zod";
import type {PromptSource} from "@reemus/harness-agency-core";

const ParametersSchema = z.record(z.string(), z.unknown());
const NamedToolSchema = z.looseObject({name: z.string().min(1)});
const FunctionSchema = NamedToolSchema.extend({parameters: ParametersSchema});
const GrammarSchema = z.looseObject({
  type: z.literal("grammar"),
  syntax: z.string(),
  definition: z.string(),
});

// Validate declarations without reordering or stripping their serialized fields.
function declarationSource<T>(
  schema: z.ZodType<T>,
  describe: (tool: T) => {label: string; children?: PromptSource[]},
) {
  return z.unknown().transform((value, ctx): PromptSource => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) ctx.addIssue({...issue});
      return z.NEVER;
    }
    const {label, children = []} = describe(parsed.data);
    return {label, text: JSON.stringify(value), children};
  });
}

function toolDefinitions(declaration: z.ZodType<PromptSource>) {
  return z.array(declaration).optional().transform(toolDefinitionsSource);
}

function toolDefinitionsSource(children: PromptSource[] = []): PromptSource {
  return {
    label: "Tool definitions",
    text:
      children.length > 0
        ? `[${children.map((child) => child.text).join(",")}]`
        : "",
    children,
  };
}

const ResponsesToolSchema = declarationSource(
  z.union([
    FunctionSchema.extend({type: z.literal("function")}),
    NamedToolSchema.extend({type: z.literal("custom"), format: GrammarSchema}),
  ]),
  (tool) => ({label: tool.name}),
);
const CompletionsToolSchema = declarationSource(
  z.union([
    z.looseObject({type: z.literal("function"), function: FunctionSchema}),
    z.looseObject({
      type: z.literal("custom"),
      custom: NamedToolSchema.extend({
        format: z.looseObject({
          type: z.literal("grammar"),
          grammar: z.looseObject({syntax: z.string(), definition: z.string()}),
        }),
      }),
    }),
  ]),
  (tool) => ({
    label: tool.type === "function" ? tool.function.name : tool.custom.name,
  }),
);
const AnthropicToolSchema = declarationSource(
  NamedToolSchema.extend({input_schema: ParametersSchema}),
  (tool) => ({label: tool.name}),
);
const GoogleFunctionSchema = declarationSource(
  NamedToolSchema.extend({parametersJsonSchema: ParametersSchema}),
  (tool) => ({label: tool.name}),
);
const GoogleToolSchema = declarationSource(
  z.object({functionDeclarations: z.array(GoogleFunctionSchema)}),
  (tool) => ({
    label: "functionDeclarations",
    children: tool.functionDeclarations,
  }),
);
const GoogleInteractionsToolSchema = declarationSource(
  FunctionSchema.extend({type: z.literal("function")}),
  (tool) => ({label: tool.name}),
);
const BedrockToolSchema = declarationSource(
  z.object({
    toolSpec: NamedToolSchema.extend({
      inputSchema: z.object({json: ParametersSchema}),
    }),
  }),
  (tool) => ({label: tool.toolSpec.name}),
);

// Ordinary conversation content is never parsed or copied.
const ConversationSchema = z.custom<unknown[]>(Array.isArray);
const TextBlockSchema = z.object({type: z.literal("text"), text: z.string()});
const InstructionMessageSchema = z.object({
  role: z.enum(["system", "developer"]),
  type: z.literal("message").optional(),
  content: z.union([
    z.string(),
    z
      .array(TextBlockSchema)
      .transform((blocks) => blocks.map((block) => block.text)),
  ]),
});
const ResponsesInstructionSchema = z.union([
  InstructionMessageSchema,
  z
    .object({
      type: z.literal("additional_tools"),
      role: z.literal("developer"),
      tools: z.array(ResponsesToolSchema).min(1),
    })
    .transform(({tools}) => ({content: "", tools})),
]);
const CompletionsInstructionSchema = z.union([
  InstructionMessageSchema,
  z
    .object({
      role: z.literal("system"),
      content: z.undefined(),
      tools: z.array(CompletionsToolSchema).min(1),
    })
    .transform(({tools}) => ({content: "", tools})),
]);
const AnthropicInstructionSchema = z.object({
  role: z.literal("system"),
  content: z
    .array(
      z.union([
        TextBlockSchema,
        z.object({
          type: z.enum(["tool_addition", "tool_removal"]),
          tool: z.object({type: z.literal("tool_reference"), name: z.string()}),
        }),
        z.object({
          type: z.literal("tool_addition"),
          tool: z.object({
            type: z.literal("tool_definition"),
            definition: AnthropicToolSchema,
          }),
        }),
      ]),
    )
    .transform((blocks) =>
      blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])),
    ),
});
const MessageRoleSchema = z.object({role: z.string().optional()});

type Instruction = {content: string | string[]; tools?: PromptSource[]};

/**
 * Reads the instructions and tools that messages carry. Those ahead of the
 * first conversation item are the baseline, and the rest are updates.
 */
function instructionMessages(schema: z.ZodType<Instruction>) {
  return ConversationSchema.transform((messages, ctx) => {
    const parts: string[] = [];
    const baselineParts: string[] = [];
    const baselineTools: PromptSource[] = [];
    let inBaseline = true;

    for (const [index, message] of messages.entries()) {
      const role = MessageRoleSchema.safeParse(message);
      if (!role.success) {
        for (const issue of role.error.issues) {
          ctx.addIssue({...issue, path: [index, ...issue.path]});
        }
        return z.NEVER;
      }
      if (role.data.role !== "system" && role.data.role !== "developer") {
        inBaseline = false;
        continue;
      }

      const instruction = schema.safeParse(message);
      if (!instruction.success) {
        for (const issue of instruction.error.issues) {
          ctx.addIssue({...issue, path: [index, ...issue.path]});
        }
        return z.NEVER;
      }

      const blocks =
        typeof instruction.data.content === "string"
          ? [instruction.data.content]
          : instruction.data.content;

      if (inBaseline) {
        const text = blocks.join("\n");
        if (text) baselineParts.push(text);
        baselineTools.push(...(instruction.data.tools ?? []));
      }
      parts.push(...blocks.filter((text) => text.length > 0));
    }

    return {
      prompt: parts.join("\n\n"),
      baselinePrompt: baselineParts.join("\n\n"),
      baselineTools,
    };
  });
}

const ResponsesRequestSchema = z.object({
  model: z.string(),
  input: instructionMessages(ResponsesInstructionSchema),
  tools: toolDefinitions(ResponsesToolSchema),
});
const CompletionsRequestSchema = z.object({
  model: z.string(),
  messages: instructionMessages(CompletionsInstructionSchema),
  tools: toolDefinitions(CompletionsToolSchema),
});
const AnthropicRequestSchema = z.object({
  model: z.string(),
  messages: instructionMessages(AnthropicInstructionSchema),
  system: z.array(TextBlockSchema).optional(),
  tools: toolDefinitions(AnthropicToolSchema),
});
const GoogleRequestSchema = z.object({
  model: z.string(),
  contents: ConversationSchema.transform(() => {}),
  config: z.object({
    systemInstruction: z.string().optional(),
    tools: toolDefinitions(GoogleToolSchema),
  }),
});
const GoogleInteractionsRequestSchema = z.object({
  model: z.string(),
  input: ConversationSchema.transform(() => {}),
  system_instruction: z.string().optional(),
  tools: toolDefinitions(GoogleInteractionsToolSchema),
});
const BedrockRequestSchema = z.object({
  modelId: z.string(),
  messages: ConversationSchema.transform(() => {}),
  system: z
    .array(
      z.union([
        z.object({text: z.string()}),
        z.object({cachePoint: z.object({type: z.literal("default")})}),
      ]),
    )
    .optional(),
  toolConfig: z.object({tools: toolDefinitions(BedrockToolSchema)}).optional(),
});

type RequestContext = {
  prompt: string;
  baselinePrompt: string;
  tools: PromptSource;
};

/**
 * Keeps instruction updates in request order, separate from the static
 * baseline.
 */
export function readRequestContext(
  payload: unknown,
  api: string,
): {ok: true; request: RequestContext} | {ok: false; error: string} {
  try {
    const request = parseRequestContext(payload, api);
    return request
      ? {ok: true, request}
      : {ok: false, error: `Unsupported API: ${api}`};
  } catch (cause) {
    // Retain only schema paths and messages, never the payload or the error object.
    const error =
      cause instanceof z.ZodError
        ? z.prettifyError(
            new z.ZodError(expandUnionIssues(cause.issues).slice(0, 3)),
          )
        : "Request decoding failed";
    return {ok: false, error};
  }
}

function parseRequestContext(
  payload: unknown,
  api: string,
): RequestContext | undefined {
  switch (api) {
    case "openai-responses":
    case "azure-openai-responses":
    case "openai-codex-responses": {
      const {input, tools} = ResponsesRequestSchema.parse(payload);
      return messagesContext(input, tools);
    }
    case "openai-completions": {
      const {messages, tools} = CompletionsRequestSchema.parse(payload);
      return messagesContext(messages, tools);
    }
    case "anthropic-messages": {
      const result = AnthropicRequestSchema.parse(payload);
      const blocks = result.system?.map((block) => block.text) ?? [];
      const baselinePrompt = blocks.join("\n");
      return {
        baselinePrompt,
        prompt: [...blocks, result.messages.prompt]
          .filter((text) => text.length > 0)
          .join("\n\n"),
        tools: result.tools,
      };
    }
    case "google-generative-ai":
    case "google-vertex": {
      const result = GoogleRequestSchema.parse(payload);
      const baselinePrompt = result.config.systemInstruction ?? "";
      return {
        baselinePrompt,
        prompt: baselinePrompt,
        tools: result.config.tools,
      };
    }
    // Built from Pi's source, untested against a live Google AI Ultra request.
    case "google-interactions": {
      const result = GoogleInteractionsRequestSchema.parse(payload);
      const baselinePrompt = result.system_instruction ?? "";
      return {baselinePrompt, prompt: baselinePrompt, tools: result.tools};
    }
    case "bedrock-converse-stream": {
      const result = BedrockRequestSchema.parse(payload);
      const blocks =
        result.system?.flatMap((block) =>
          "text" in block ? [block.text] : [],
        ) ?? [];
      const baselinePrompt = blocks.join("\n");
      return {
        baselinePrompt,
        prompt: blocks.filter((text) => text.length > 0).join("\n\n"),
        tools: result.toolConfig?.tools ?? toolDefinitionsSource(),
      };
    }
  }
}

/** Pi declares the first tools in the request's own field or in messages. */
function messagesContext(
  messages: Omit<RequestContext, "tools"> & {baselineTools: PromptSource[]},
  tools: PromptSource,
): RequestContext {
  const {prompt, baselinePrompt, baselineTools} = messages;
  return {
    prompt,
    baselinePrompt,
    tools: toolDefinitionsSource([...tools.children, ...baselineTools]),
  };
}

function expandUnionIssues(
  issues: z.ZodError["issues"],
  prefix: PropertyKey[] = [],
): z.ZodError["issues"] {
  return issues.flatMap((issue) => {
    const path = [...prefix, ...issue.path];
    return issue.code === "invalid_union"
      ? issue.errors.flatMap((branch) => expandUnionIssues(branch, path))
      : [{...issue, path}];
  });
}
