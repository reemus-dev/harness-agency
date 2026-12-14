import {micromark} from "micromark";
import {gfm, gfmHtml} from "micromark-extension-gfm";
import {describe, expect, test} from "vitest";
import {unwrapProse} from "./text.js";

const lines = (...text: string[]) => text.join("\n");

describe("unwrapProse", () => {
  test("joins the wrapped lines of each paragraph", () => {
    const source = lines(
      "A paragraph that",
      "wraps.",
      "",
      "- A bullet that",
      "  wraps.",
      "  - A nested bullet",
      "    that wraps.",
      "",
      "  A second paragraph",
      "  that wraps.",
      "",
      "> A quote that",
      "> wraps.",
      "> > A nested quote",
      "> > that wraps.",
    );

    expect(unwrapProse(source)).toBe(
      lines(
        "A paragraph that wraps.",
        "",
        "- A bullet that wraps.",
        "  - A nested bullet that wraps.",
        "",
        "  A second paragraph that wraps.",
        "",
        "> A quote that wraps.",
        "> > A nested quote that wraps.",
      ),
    );
  });

  test("leaves blocks other than paragraphs as they are", () => {
    const source = lines(
      "```ts",
      'const fenced = "code";',
      "```",
      "",
      "    indented code",
      "    keeps its lines",
      "",
      "| Table | Head |",
      "| ----- | ---- |",
      "| a     | b    |",
      "",
      "<example>",
      "Raw HTML keeps",
      "its lines.",
      "</example>",
    );

    expect(unwrapProse(source)).toBe(source);
  });

  test("keeps hard breaks", () => {
    const source = lines(
      "A backslash break\\",
      "then more.",
      "A two-space break  ",
      "then more.",
    );

    expect(unwrapProse(source)).toBe(
      lines(
        "A backslash break\\",
        "then more. A two-space break  ",
        "then more.",
      ),
    );
  });

  test("keeps a line of only Liquid tags on its own line", () => {
    const source = lines(
      "Opening",
      '{{% claude_section "memory" %}}',
      "Closing text that wraps {{# cwd #}}",
      "inline.",
      "- {{% if isPi -%}}",
      "  Pi only",
      "  {{% endif %}} {{# date #}}",
    );

    expect(unwrapProse(source)).toBe(
      lines(
        "Opening",
        '{{% claude_section "memory" %}}',
        "Closing text that wraps {{# cwd #}} inline.",
        "- {{% if isPi -%}}",
        "  Pi only",
        "  {{% endif %}} {{# date #}}",
      ),
    );
  });

  test.each(["prettier", "oxfmt"])(
    "leaves blocks a %s ignore directive covers",
    (formatter) => {
      const source = lines(
        `<!-- ${formatter}-ignore -->`,
        "Kept",
        "lines.",
        "",
        "Joined",
        "lines.",
        "",
        `<!-- ${formatter}-ignore-start -->`,
        "Kept",
        "",
        "lines",
        "too.",
        `<!-- ${formatter}-ignore-end -->`,
        "",
        "Joined",
        "again.",
        "",
        "<!--",
        `${formatter}-ignore`,
        "-->",
        "Kept",
        "again.",
      );

      expect(unwrapProse(source)).toBe(
        lines(
          `<!-- ${formatter}-ignore -->`,
          "Kept",
          "lines.",
          "",
          "Joined lines.",
          "",
          `<!-- ${formatter}-ignore-start -->`,
          "Kept",
          "",
          "lines",
          "too.",
          `<!-- ${formatter}-ignore-end -->`,
          "",
          "Joined again.",
          "",
          "<!--",
          `${formatter}-ignore`,
          "-->",
          "Kept",
          "again.",
        ),
      );
    },
  );

  // A renderer shows a soft break as a space, so unwrapping must change no
  // rendered output beyond whitespace outside code blocks.
  test("changes nothing a Markdown renderer shows", () => {
    const source = lines(
      "# Title",
      "",
      "A paragraph with `a code span",
      "across lines` and a [link",
      'text](https://example.com "a title',
      'on two lines").',
      "",
      "- A tight item that",
      "  wraps.",
      "  - A nested item",
      "    that wraps.",
      "- A loose item that",
      "  wraps.",
      "",
      "  Its second paragraph",
      "  wraps too.",
      "",
      "1. An ordered item",
      "   that wraps.",
      "",
      "> A quote that",
      "> wraps, with a lazy line",
      "that continues it.",
      ">",
      "> > A nested quote",
      "> > that wraps.",
      "",
      "A hard break\\",
      "then more, and another  ",
      "then a soft",
      "break.",
      "",
      "Setext heading",
      "that wraps",
      "==========",
      "",
      "    indented code",
      "    keeps its lines",
      "",
      "```ts",
      'const fenced = "code";',
      'const keeps = "lines";',
      "```",
      "",
      "| Table | Head |",
      "| ----- | ---- |",
      "| a     | b    |",
      "Text after a table",
      "",
      "<example>",
      "Raw HTML keeps",
      "its lines.",
      "</example>",
      "",
      "* [ ] A task that",
      "  wraps.",
      "",
      "Closing text",
      "that wraps.",
    );
    const unwrapped = unwrapProse(source);

    expect(unwrapped).not.toBe(source);
    expect(renderedText(unwrapped)).toBe(renderedText(source));
  });
});

/** HTML with whitespace outside `<pre>` blocks collapsed, as a browser shows it. */
function renderedText(markdown: string): string {
  const html = micromark(markdown, {
    allowDangerousHtml: true,
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });
  return html
    .split(/(<pre>[\s\S]*?<\/pre>)/u)
    .map((part, index) =>
      index % 2 === 1 ? part : part.replaceAll(/\s+/gu, " "),
    )
    .join("");
}
