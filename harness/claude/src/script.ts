import {text} from "node:stream/consumers";
import {z} from "zod";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {renderClaudePrompt, RenderRequestSchema} from "./prompt.js";
import {ReportRequestSchema, writePromptReport} from "./report.js";

// The mod's hooks run this file with Node, since the mod runtime has none.
// It reads one JSON request on stdin and prints one JSON answer on stdout.

const RequestSchema = z.discriminatedUnion("command", [
  RenderRequestSchema,
  ReportRequestSchema,
]);

try {
  const request = RequestSchema.parse(JSON.parse(await text(process.stdin)));
  const answer =
    request.command === "render"
      ? await renderClaudePrompt(request)
      : await writePromptReport(request);

  process.stdout.write(JSON.stringify(answer));
} catch (error) {
  process.stderr.write(`${errorMessage(error)}\n`);
  process.exitCode = 1;
}
