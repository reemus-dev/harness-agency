import os from "node:os";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";

/** Runs a command body, reporting failures as `error: <message>`. */
export async function report(body: () => Promise<void>) {
  try {
    await body();
  } catch (cause) {
    process.stderr.write(`error: ${errorMessage(cause)}\n`);
    process.exitCode = 1;
  }
}

/** Resolves a prompt argument, reading stdin when omitted or `-`. */
export async function readPrompt(value: string | undefined): Promise<string> {
  const prompt =
    value === undefined || value === "-" ? await readStdin() : value;
  if (!prompt.trim()) {
    throw new TypeError("Prompt is empty");
  }
  return prompt;
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    throw new TypeError("Pass a PROMPT argument or pipe the prompt on stdin");
  }

  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Splits argv at the first `--`; what follows goes to the child's `pi`. */
export function splitPiArgs(argv: readonly string[]) {
  const index = argv.indexOf("--");
  return index === -1
    ? {cliArgs: [...argv], piArgs: []}
    : {cliArgs: argv.slice(0, index), piArgs: argv.slice(index + 1)};
}

export function writeJsonLine(value: unknown) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** Collapses whitespace and truncates to a display width. */
export function clip(text: string, width: number): string {
  const chars = Array.from(text.replaceAll(/\s+/gu, " ").trim());
  return chars.length > width
    ? `${chars.slice(0, width - 1).join("")}…`
    : chars.join("");
}

export function tildify(filePath: string): string {
  const home = os.homedir();
  return filePath.startsWith(`${home}/`)
    ? `~${filePath.slice(home.length)}`
    : filePath;
}

/** Compact elapsed time such as `45s`, `2m10s`, or `3h05m`. */
export function formatAge(fromIso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(fromIso)) / 1000));
  if (seconds < 60) return `${seconds}s`;

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${pad2(seconds % 60)}s`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${pad2(minutes % 60)}m`;

  return `${Math.floor(hours / 24)}d`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}
