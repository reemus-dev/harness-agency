import dedent from "dedent";
import {stringify as stringifyYaml} from "yaml";

type RecordUnknown = Record<string, unknown>;

/**
 * Multi-line string helper that automatically handles indentation even for
 * templated values.
 */
export const unindent = dedent.withOptions({alignValues: true});

export function escapeXml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function cleanText(value?: string): string | undefined {
  const cleaned = value?.replaceAll(/\s+/gu, " ").trim();
  if (!cleaned) return;
  return cleaned;
}

function cleanTextProps<T extends RecordUnknown>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      typeof v === "string" ? cleanText(v) : v,
    ]),
  ) as T;
}

export function renderYaml(value: RecordUnknown | RecordUnknown[]): string {
  const cleaned = Array.isArray(value)
    ? value.map(cleanTextProps)
    : cleanTextProps(value);
  return stringifyYaml(cleaned, {lineWidth: 0});
}
