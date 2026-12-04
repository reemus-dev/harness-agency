import {z} from "zod";
import {isRecord} from "@reemus/harness-agency-core/utils/guards";
import {AGENCY_VERSION} from "../constants.js";

export const CONTROL_PROTOCOL_VERSION = 1;

// ── Messages: Requests, Replies & Events ─────────

const ControlRequestBaseSchema = z.strictObject({
  v: z.literal(CONTROL_PROTOCOL_VERSION),
  id: z.string().min(1),
  type: z.literal("request"),
  data: z.undefined().optional(),
});
const ControlReplyBaseSchema = z.strictObject({
  v: z.literal(CONTROL_PROTOCOL_VERSION),
  id: z.string().min(1),
  type: z.literal("reply"),
});
// Every version keeps this shape, so a parent shows a child's refusal whatever
// version the child runs.
const ControlErrorReplySchema = ControlReplyBaseSchema.extend({
  v: z.number(),
  ok: z.literal(false),
  error: z.string(),
});

const ControlEventBaseSchema = z.strictObject({
  v: z.literal(CONTROL_PROTOCOL_VERSION),
  type: z.literal("event"),
  event: z.literal("end"),
});

/**
 * The usage of the child's model replies to its task, per provider and model,
 * which its parent adds to its own session. End files that an earlier Agency
 * wrote lack it.
 */
const ControlUsageSchema = z.strictObject({
  provider: z.string(),
  model: z.string(),
  usage: z.strictObject({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
    totalTokens: z.number(),
    cost: z.strictObject({
      input: z.number(),
      output: z.number(),
      cacheRead: z.number(),
      cacheWrite: z.number(),
      total: z.number(),
    }),
  }),
});

export type ControlUsage = z.infer<typeof ControlUsageSchema>;

const ControlCompletedEndEventSchema = ControlEventBaseSchema.extend({
  result: z.literal("completed"),
  reason: z.literal("agent_completed"),
  stopReason: z.string().nullable().optional(),
  resultText: z.string().optional(),
  usage: z.array(ControlUsageSchema).optional(),
});

const ControlFailedEndEventSchema = ControlEventBaseSchema.extend({
  result: z.literal("failed"),
  reason: z.enum(["agent_failed", "agent_aborted"]),
  stopReason: z.string().nullable().optional(),
  errorMessage: z.string().optional(),
  usage: z.array(ControlUsageSchema).optional(),
});

const ControlActivationFailedEndEventSchema = ControlEventBaseSchema.extend({
  result: z.literal("failed"),
  reason: z.literal("activation_failed"),
  message: z.string(),
});

const ControlRenderFailedEndEventSchema = ControlEventBaseSchema.extend({
  result: z.literal("failed"),
  reason: z.literal("render_failed"),
  errorMessage: z.string(),
});

const ControlEndEventSchema = z.union([
  ControlCompletedEndEventSchema,
  ControlFailedEndEventSchema,
  ControlActivationFailedEndEventSchema,
  ControlRenderFailedEndEventSchema,
]);

/** One terminal lifecycle event emitted by the child control socket. */
export type ControlEndEvent = z.infer<typeof ControlEndEventSchema>;

/** Omit keys from each member of a union without collapsing it. */
type DistributiveOmit<T, K extends keyof T> = T extends unknown
  ? Omit<T, K>
  : never;

/** Terminal event payload without the protocol envelope. */
type ControlEndEventData = DistributiveOmit<
  ControlEndEvent,
  "v" | "type" | "event"
>;

/** One observed activity entry in the child's live run log. */
const ControlActivitySchema = z.discriminatedUnion("kind", [
  z.strictObject({kind: z.literal("message"), text: z.string()}),
  z.strictObject({
    kind: z.literal("tool"),
    toolCallId: z.string(),
    name: z.string(),
    args: z.unknown(),
    isError: z.boolean(),
    isComplete: z.boolean(),
  }),
]);

const ControlStatusSchema = z.strictObject({
  idle: z.boolean(),
  agentId: z.string(),
  turns: z.number(),
  toolCalls: z.number(),
  activity: z.array(ControlActivitySchema),
  endEvent: ControlEndEventSchema.optional(),
});

/** Final status snapshot a child persists once it has ended. */
export const ControlEndStatusSchema = ControlStatusSchema.extend({
  endEvent: ControlEndEventSchema,
});

const ControlStatusRequestSchema = ControlRequestBaseSchema.extend({
  command: z.literal("status"),
});
const ControlStatusReplySchema = ControlReplyBaseSchema.extend({
  ok: z.literal(true),
  data: ControlStatusSchema,
});

const ControlAbortRequestSchema = ControlRequestBaseSchema.extend({
  command: z.literal("abort"),
});

/**
 * Hands the child its task. The child accepts it only once its agent is active
 * and its Agency has the parent's version, so a child without a working Agency
 * never runs the task as plain Pi. Every version keeps `data.agencyVersion`, so
 * a child reads it from a request it cannot otherwise read.
 */
const ControlStartRequestSchema = ControlRequestBaseSchema.extend({
  command: z.literal("start"),
  data: z.strictObject({
    agencyVersion: z.string(),
    promptPath: z.string(),
  }),
});

/** Accepts an `abort` or `start` request. */
const ControlAcceptedReplySchema = ControlReplyBaseSchema.extend({
  ok: z.literal(true),
  data: z.undefined().optional(),
});

const ControlRequestSchema = z.discriminatedUnion("command", [
  ControlStatusRequestSchema,
  ControlAbortRequestSchema,
  ControlStartRequestSchema,
]);
const ControlReplySchema = z.union([
  ControlStatusReplySchema,
  ControlAcceptedReplySchema,
  ControlErrorReplySchema,
]);

export type ControlRequest = z.infer<typeof ControlRequestSchema>;
export type ControlReply = z.infer<typeof ControlReplySchema>;
export type ControlStartData = z.infer<
  typeof ControlStartRequestSchema
>["data"];

/** One observed activity entry in the child's live run log. */
export type ControlActivity = z.infer<typeof ControlActivitySchema>;
/** Live status snapshot exposed over the child control socket. */
export type ControlStatus = z.infer<typeof ControlStatusSchema>;
export type ControlEndStatus = z.infer<typeof ControlEndStatusSchema>;
type ControlStatusReply = z.infer<typeof ControlStatusReplySchema>;
type ControlAcceptedReply = z.infer<typeof ControlAcceptedReplySchema>;
type ControlErrorReply = z.infer<typeof ControlErrorReplySchema>;

// ── Messages ─────────

export type ControlMessage = ControlRequest | ControlReply | ControlEndEvent;

/** Creates the success reply for an accepted `abort` or `start` request. */
export function createControlAcceptedReply(
  requestId: string,
): ControlAcceptedReply {
  return {
    v: CONTROL_PROTOCOL_VERSION,
    id: requestId,
    type: "reply",
    ok: true,
  };
}

/** Creates the success reply for a status request. */
export function createControlStatusReply(
  requestId: string,
  data: ControlStatus,
): ControlStatusReply {
  return {
    v: CONTROL_PROTOCOL_VERSION,
    id: requestId,
    type: "reply",
    ok: true,
    data,
  };
}

/** Creates an error reply for a request that supplied an id. */
export function createControlErrorReply(
  requestId: string,
  error: string,
): ControlErrorReply {
  return {
    v: CONTROL_PROTOCOL_VERSION,
    id: requestId,
    type: "reply",
    ok: false,
    error,
  };
}

/** Adds the fixed protocol envelope around terminal event data. */
export function createControlEndEvent(
  params: ControlEndEventData,
): ControlEndEvent {
  return {
    v: CONTROL_PROTOCOL_VERSION,
    type: "event",
    event: "end",
    ...params,
  };
}

// ── Encoding & Decoding ─────────

export type ControlDecodeResult<T> =
  | {ok: true; value: T}
  | {ok: false; error: string; id?: string};

/** Encodes one protocol object as one NDJSON line. */
export function encodeControlMessage(message: ControlMessage): string {
  return `${JSON.stringify(message)}\n`;
}

/** Splits UTF-8 socket text into complete lines and a carry buffer. */
export function readControlLines(params: {buffer: string; chunk: string}): {
  lines: string[];
  buffer: string;
} {
  const source = `${params.buffer}${params.chunk}`;
  const parts = source.split("\n");
  const buffer = parts.pop() ?? "";
  const lines = parts.map((line) => stripTrailingCarriageReturn(line));
  return {lines, buffer};
}

const StartVersionSchema = z.object({
  command: z.literal("start"),
  data: z.object({agencyVersion: z.string()}),
});

/**
 * Decodes and validates a client request line. A `start` request from another
 * Agency version fails with the versions, before the rest of it is read.
 */
export function decodeControlRequestLine(
  line: string,
): ControlDecodeResult<ControlRequest> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return {ok: false, error: "Malformed JSON"};
  }

  const start = StartVersionSchema.safeParse(parsed);
  if (start.success && start.data.data.agencyVersion !== AGENCY_VERSION) {
    const {agencyVersion} = start.data.data;
    return {
      ok: false,
      error: `The subagent's Pi loaded Agency ${AGENCY_VERSION}, but its parent runs Agency ${agencyVersion}. Use the same Agency version for both.`,
      id: readStringField(parsed, "id"),
    };
  }
  return validateControlMessage(parsed, ControlRequestSchema);
}

/** Decodes and validates a server reply line. */
export function decodeControlReplyLine(
  line: string,
): ControlDecodeResult<ControlReply> {
  return decodeControlLine(line, ControlReplySchema);
}

/** Decodes and validates a terminal end-event line. */
export function decodeControlEndEventLine(
  line: string,
): ControlDecodeResult<ControlEndEvent> {
  return decodeControlLine(line, ControlEndEventSchema);
}

function decodeControlLine<T>(
  line: string,
  schema: z.ZodType<T>,
): ControlDecodeResult<T> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return {ok: false, error: "Malformed JSON"};
  }
  return validateControlMessage(parsed, schema);
}

function validateControlMessage<T>(
  parsed: unknown,
  schema: z.ZodType<T>,
): ControlDecodeResult<T> {
  const id = readStringField(parsed, "id");

  const result = schema.safeParse(parsed);
  if (!result.success) {
    const error = z.prettifyError(result.error);
    return {ok: false, error, id};
  }

  return {ok: true, value: result.data};
}

function readStringField(value: unknown, field: string) {
  if (!isRecord(value)) return;
  const fieldValue = value[field];
  return typeof fieldValue === "string" && fieldValue.length > 0
    ? fieldValue
    : undefined;
}

function stripTrailingCarriageReturn(line: string) {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
