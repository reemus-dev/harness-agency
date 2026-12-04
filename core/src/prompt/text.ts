import type {Paragraph, Parents} from "mdast";
import {fromMarkdown} from "mdast-util-from-markdown";
import {gfmFromMarkdown} from "mdast-util-gfm";
import {gfm} from "micromark-extension-gfm";

/** Strip standalone formatter directives from authored template source only. */
export function stripFormatterDirectives(text: string): string {
  return text.replaceAll(
    /^[\t ]*<!--[\t ]*(?:prettier|oxfmt)-ignore(?:-start|-end)?[\t ]*-->[\t ]*(?:\r?\n|$)/gmu,
    "",
  );
}

/** Preserve indentation, Markdown hard breaks, and interior blank lines. */
export function trimPromptBlankLines(text: string): string {
  if (!text.trim()) return "";
  return text.replaceAll(/^(?:[\t ]*\r?\n)+|(?:\r?\n[\t ]*)+$/gu, "");
}

// ─── Prose Unwrapping ───

/** A block-level HTML comment that tells Prettier or oxfmt to leave a block. */
const IGNORE_DIRECTIVE =
  /^<!--[\t ]*(?:prettier|oxfmt)-ignore(?<range>-start|-end)?[\t ]*-->$/u;

/**
 * A line of only Liquid tags and outputs, after any container prefix or list
 * marker. Such a line can render whole blocks, so it keeps its own line.
 */
const LIQUID_LINE =
  /^[\t >]*(?:(?:[-+*]|\d{1,9}[.)])[\t ]+)?(?:\{\{[%#](?:(?![%#]\}\}).)*[%#]\}\}[\t ]*)+\s*$/u;

type QuotedParagraph = {paragraph: Paragraph; quoteDepth: number};
type SourceSpan = {start: number; end: number};

/**
 * Joins the lines of each paragraph with one space, which is how Markdown
 * renders a soft break. Code, tables, HTML, hard breaks, lines of only Liquid
 * tags, and blocks a formatter ignore directive covers keep their line breaks.
 */
export function unwrapProse(source: string): string {
  const tree = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const breaks = unwrappableParagraphs(tree, 0).flatMap((quoted) =>
    softBreaks(source, quoted),
  );

  let result = "";
  let from = 0;
  for (const {start, end} of breaks) {
    result += `${source.slice(from, start)} `;
    from = end;
  }
  return result + source.slice(from);
}

function unwrappableParagraphs(
  parent: Parents,
  quoteDepth: number,
): QuotedParagraph[] {
  const found: QuotedParagraph[] = [];
  let ignoreNext = false;
  let ignoreRange = false;

  for (const node of parent.children) {
    const directive =
      node.type === "html" ? IGNORE_DIRECTIVE.exec(node.value.trim()) : null;
    if (directive) {
      switch (directive.groups?.range) {
        case "-start":
          ignoreRange = true;
          break;
        case "-end":
          ignoreRange = false;
          break;
        case undefined:
          ignoreNext = true;
      }
      continue;
    }

    if (ignoreNext || ignoreRange) {
      ignoreNext = false;
      continue;
    }

    if (node.type === "paragraph") {
      found.push({paragraph: node, quoteDepth});
    } else if ("children" in node) {
      const depth = quoteDepth + (node.type === "blockquote" ? 1 : 0);
      found.push(...unwrappableParagraphs(node, depth));
    }
  }

  return found;
}

/**
 * Each soft break's span: the trailing spaces, the line ending, and the next
 * line's container prefix.
 */
function softBreaks(
  source: string,
  {paragraph, quoteDepth}: QuotedParagraph,
): SourceSpan[] {
  const start = paragraph.position?.start.offset;
  const end = paragraph.position?.end.offset;
  // fromMarkdown positions every node, so this skips none.
  if (start === undefined || end === undefined) return [];

  const lineBreak = new RegExp(
    `([\\t ]*)\\r?\\n(?: {0,3}>){0,${quoteDepth}}[\\t ]*`,
    "gu",
  );
  const spans: SourceSpan[] = [];

  for (const match of source.slice(start, end).matchAll(lineBreak)) {
    const trailing = match[1] ?? "";
    const at = start + match.index;
    const next = at + match[0].length;
    const lineEnd = source.indexOf("\n", next);
    const line = source.slice(source.lastIndexOf("\n", at - 1) + 1, at);
    const nextLine = source.slice(next, lineEnd === -1 ? undefined : lineEnd);

    const hardBreak =
      trailing.endsWith("  ") || (trailing === "" && source[at - 1] === "\\");
    if (hardBreak || LIQUID_LINE.test(line) || LIQUID_LINE.test(nextLine)) {
      continue;
    }

    spans.push({start: at, end: next});
  }

  return spans;
}
