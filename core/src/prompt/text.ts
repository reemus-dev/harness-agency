import type {Paragraph, Parents} from "mdast";
import {fromMarkdown} from "mdast-util-from-markdown";
import {gfmFromMarkdown} from "mdast-util-gfm";
import {gfm} from "micromark-extension-gfm";

// ─── Tool Directives ───

/** The content of a comment that a formatter or linter obeys. */
const DIRECTIVE = new RegExp(
  [
    // Prettier and oxfmt take no arguments, so more text makes it a plain comment.
    String.raw`@(?:no)?(?:format|prettier)$`,
    String.raw`(?:prettier|oxfmt)-ignore(?:-start|-end)?$`,
    String.raw`(?:biome|deno-fmt|dprint)-ignore(?:-(?:start|end|file|all))?(?![\w-])`,
    String.raw`(?:eslint|markdown-link-check|markdownlint|rumdl|textlint)-(?:disable|enable)(?:-(?:file|line|next-line))?(?![\w-])`,
    String.raw`(?:markdownlint|rumdl)-(?:capture|restore|configure-file)(?![\w-])`,
    String.raw`lint\s+(?:disable|enable|ignore)(?![\w-])`,
    String.raw`vale\s+(?:(?:on|off)$|[\w.-]+(?:\[.*\])?\s*=)`,
    String.raw`(?:cspell|spell-?checker):`,
  ]
    .map((directive) => `^${directive}`)
    .join("|"),
  "iu",
);

/** A line's indentation, quote markers, and list markers, then its content. */
const LINE_PARTS =
  /^(?<prefix>(?:[\t >]|(?:[-+*]|\d{1,9}[.)])(?=[\t ]))*)(?<content>[\s\S]*)$/u;

const COMMENT = String.raw`<!--(?:(?!-->).)*-->`;

/**
 * An inline code span, or a comment. The comment takes the spaces before it
 * unless text follows, which still needs them.
 */
const CODE_SPAN_OR_COMMENT = new RegExp(
  [
    String.raw`(?<!\x60)(?<ticks>\x60+)(?!\x60).*?(?<!\x60)\k<ticks>(?!\x60)`,
    String.raw`(?:(?<![\t ])[\t ]+(?=${COMMENT}(?:\s|$)))?${COMMENT}`,
  ].join("|"),
  "gu",
);

type Fence = {marker: string; prefix: string};

/**
 * Strip comments that instruct a formatter or linter, from authored template
 * source only. Fenced code keeps them, since there they are content.
 *
 * This reads lines, not a Markdown tree: prompts wrap fences in XML tags, and
 * Markdown sees such a block as HTML with no fence in it.
 */
export function stripToolDirectives(text: string): string {
  const lines = text.split(/(?<=\n)/u);
  const kept: string[] = [];
  let fence: Fence | undefined;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const {prefix, content} = lineParts(line);

    if (fence) {
      if (closesFence(fence, prefix, content)) fence = undefined;
      kept.push(line);
      continue;
    }

    const marker = /^(?:`{3,}(?!.*`)|~{3,})/u.exec(content)?.[0];
    if (marker) {
      fence = {marker, prefix};
      kept.push(line);
      continue;
    }

    const end = content.startsWith("<!--")
      ? lines.findIndex((other, at) => at >= index && other.includes("-->"))
      : -1;
    if (end !== -1) {
      const comment = lines.slice(index, end + 1).join("");
      if (isDirectiveBlock(comment.slice(prefix.length))) {
        const next = continueItem(lines, end + 1, prefix);
        if (next) {
          // The item's content moves up beside its marker, and is read next.
          const moved = lines[next.at] ?? "";
          lines[next.at] = next.prefix + moved.slice(next.prefix.length);
          index = next.at - 1;
        } else {
          index = end;
        }
        continue;
      }
      if (end > index) {
        kept.push(comment);
        index = end;
        continue;
      }
    }

    kept.push(
      line.replaceAll(CODE_SPAN_OR_COMMENT, (match) =>
        isLineDirective(match.trimStart()) ? "" : match,
      ),
    );
  }

  return kept.join("");
}

function lineParts(line: string) {
  const {prefix = "", content = ""} = LINE_PARTS.exec(line)?.groups ?? {};
  return {prefix, content};
}

function isDirective(commentBody: string): boolean {
  return DIRECTIVE.test(commentBody.replaceAll(/\n[\t >]*/gu, "\n").trim());
}

/** Whether the text is a comment whose directive is for its own line. */
function isLineDirective(text: string): boolean {
  if (!text.startsWith("<!--")) return false;
  const body = text.slice(4, -3);
  return isDirective(body) && /[-:]\s*disable-line(?![\w-])/iu.test(body);
}

/** Whether the text is one directive comment and nothing else. */
function isDirectiveBlock(text: string): boolean {
  const end = text.indexOf("-->");
  return !text.slice(end + 3).trim() && isDirective(text.slice(4, end));
}

/** A closing fence sits in the opening fence's quote, at most 3 columns deeper. */
function closesFence(fence: Fence, prefix: string, content: string): boolean {
  const closing = content.trimEnd();
  const quotes = prefix.split(">");
  const openingQuotes = fence.prefix.split(">");

  return (
    closing.length >= fence.marker.length &&
    closing === fence.marker.charAt(0).repeat(closing.length) &&
    /^[\t >]*$/u.test(prefix) &&
    quotes.length === openingQuotes.length &&
    (quotes.at(-1) ?? "").length <= (openingQuotes.at(-1) ?? "").length + 3
  );
}

/**
 * Where a list item's content continues, when `prefix` opens an item, and the
 * part of `prefix` that still applies there. A nested item that holds nothing
 * more is left out of it. Undefined when no item in `prefix` holds more.
 */
function continueItem(
  lines: readonly string[],
  from: number,
  prefix: string,
): {at: number; prefix: string} | undefined {
  const at = lines.findIndex(
    (line, index) => index >= from && /[^\s>]/u.test(line),
  );

  let open = prefix;
  while (/[^\t >]/u.test(open)) {
    if (lines[at]?.startsWith(open.replaceAll(/[^\t >]/gu, " "))) {
      return {at, prefix: open};
    }
    open = open.replace(/(?:[-+*>]|\d+[.)])[\t ]*$/u, "");
  }
  return undefined;
}

/** Preserve indentation, Markdown hard breaks, and interior blank lines. */
export function trimPromptBlankLines(text: string): string {
  if (!text.trim()) return "";
  return text.replaceAll(/^(?:[\t ]*\r?\n)+|(?:\r?\n[\t ]*)+$/gu, "");
}

// ─── Prose Unwrapping ───

/** A block-level HTML comment that tells Prettier or oxfmt to leave a block. */
const IGNORE_DIRECTIVE =
  /^<!--\s*(?:prettier|oxfmt)-ignore(?<range>-start|-end)?\s*-->$/u;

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
