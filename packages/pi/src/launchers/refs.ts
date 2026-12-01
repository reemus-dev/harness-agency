import {z} from "zod";

const HerdrLaunchRefSchema = z.strictObject({
  kind: z.literal("herdr"),
  tabId: z.string(),
});

/**
 * Rex resolves block IDs only within the caller's session unless one is given,
 * so the ref carries the session it launched into.
 */
const RexLaunchRefSchema = z.strictObject({
  kind: z.literal("rex"),
  sessionId: z.string(),
  blockId: z.string(),
});

/**
 * Persisted locator for a launched child. Any process can close it, regardless
 * of the multiplexer that process runs in.
 */
export const LaunchRefSchema = z.discriminatedUnion("kind", [
  HerdrLaunchRefSchema,
  RexLaunchRefSchema,
]);

export type HerdrLaunchRef = z.infer<typeof HerdrLaunchRefSchema>;
export type RexLaunchRef = z.infer<typeof RexLaunchRefSchema>;
export type LaunchRef = z.infer<typeof LaunchRefSchema>;
