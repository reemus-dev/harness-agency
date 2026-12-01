import {homedir} from "node:os";
import path from "node:path";
import type {Theme, ThemeColor} from "@earendil-works/pi-coding-agent";
import {
  type Color,
  okhslColor,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type {PromptSource} from "@reemus/harness-agency-core";

export type ContextCost = {
  label: string;
  characters: number;
  children: ContextCost[];
};

type PromptResourceKind = "skills" | "subagents" | "context";
type PromptResourceCost = ContextCost & {kind: PromptResourceKind};

export type ContextReport = {
  agent: string;
  model: string;
  contextWindow: number | undefined;
  capturedAt: string | undefined;
  prompt: ContextCost;
  tools: ContextCost;
  resources: PromptResourceCost[];
  notes: string[];
};

/** Keep counts and labels, not prompt or request contents, in the baseline. */
export function measureContext(source: PromptSource): ContextCost {
  return {
    label: source.label,
    characters: source.text.length,
    children: source.children.map(measureContext),
  };
}

/**
 * Attribute only unchanged, non-overlapping output, leaving other text at the
 * parent.
 */
export function attributePrompt(
  text: string,
  sources: readonly PromptSource[],
): PromptSource {
  const occupied: {start: number; end: number}[] = [];
  const children: PromptSource[] = [];
  const locate = (source: PromptSource) => {
    let start = source.text ? text.indexOf(source.text) : -1;
    while (start !== -1) {
      const matchStart = start;
      const end = matchStart + source.text.length;
      if (
        !occupied.some((range) => matchStart < range.end && end > range.start)
      ) {
        occupied.push({start: matchStart, end});
        children.push(source);
        return;
      }
      start = text.indexOf(source.text, start + 1);
    }
    for (const child of source.children) locate(child);
  };
  for (const source of sources) locate(source);
  return {label: "System prompt", text, children};
}

/** Resource entries form disjoint portions of the full prompt. */
export function measurePromptResources(prompt: string): PromptResourceCost[] {
  const groups = [
    {
      kind: "skills",
      label: "Skill descriptions",
      pattern: /<SKILL\b[^>]*>[\s\S]*?<\/SKILL>/giu,
      name: (text: string) =>
        xmlAttribute(text, "name") ?? xmlElement(text, "name"),
    },
    {
      kind: "subagents",
      label: "Subagent descriptions",
      pattern: /<subagent\b[^>]*>[\s\S]*?<\/subagent>/giu,
      name: (text: string) => xmlAttribute(text, "id"),
    },
    {
      kind: "context",
      label: "Context files",
      pattern:
        /<(CONTEXT_FILE|project_context_file|project_instructions)\b[^>]*>[\s\S]*?<\/\1>/gu,
      name: (text: string) => xmlAttribute(text, "path"),
    },
  ] as const;
  const matches = groups
    .flatMap(({kind, pattern, name}) =>
      [...prompt.matchAll(pattern)].flatMap((match) => {
        const label = name(match[0]);
        return label
          ? [
              {
                kind,
                label,
                start: match.index,
                end: match.index + match[0].length,
              },
            ]
          : [];
      }),
    )
    .toSorted((a, b) => a.start - b.start || b.end - a.end);

  // An outer context file owns XML examples inside it. Never count the same
  // characters again as a skill or subagent contribution to the budget.
  let end = 0;
  const entries = new Map<PromptResourceKind, Map<string, ContextCost>>();
  for (const match of matches) {
    if (match.start < end) continue;
    end = match.end;
    const group = entries.get(match.kind) ?? new Map<string, ContextCost>();
    entries.set(match.kind, group);
    const cost = group.get(match.label) ?? {
      label: match.label,
      characters: 0,
      children: [],
    };
    cost.characters += match.end - match.start;
    group.set(match.label, cost);
  }
  return groups.flatMap(({kind, label}) => {
    const children = [...(entries.get(kind)?.values() ?? [])];
    return children.length === 0
      ? []
      : [
          {
            kind,
            label,
            characters: children.reduce(
              (sum, child) => sum + child.characters,
              0,
            ),
            children,
          },
        ];
  });
}

function xmlAttribute(text: string, name: string) {
  const openingTag = text.slice(0, text.indexOf(">") + 1);
  return openingTag.match(
    new RegExp(String.raw`\b${name}="([^"]*)"`, "u"),
  )?.[1];
}

function xmlElement(text: string, name: string) {
  return text.match(
    new RegExp(String.raw`<${name}>([\s\S]*?)</${name}>`, "u"),
  )?.[1];
}

// ── Presentation ─────────

// Theme syntax colors can coincide. Category hues must remain distinct.
const CATEGORY_STYLES = {
  prompt: {icon: "󰈙", hue: 80},
  skills: {icon: "󰘦", hue: 145},
  subagents: {icon: "󰚩", hue: 300},
  context: {icon: "󰈔", hue: 245},
  tools: {icon: "󰒓", hue: 0},
} as const;

type ContextColor = ThemeColor | Color;
type ContextRow = {
  label: string;
  characters: number;
  color: ContextColor;
  depth: number;
  emphasis: "total" | "group" | "item";
};

export function renderContextReport(
  report: ContextReport,
  theme: Theme,
): string {
  const width = Math.max(1, Math.min(160, (process.stdout.columns ?? 80) - 4));
  const columns = width >= 100 ? 2 : 1;
  const gap = 4;
  const sectionWidth = Math.floor((width - gap * (columns - 1)) / columns);
  const categoryColor = (kind: keyof typeof CATEGORY_STYLES) =>
    okhslColor(
      CATEGORY_STYLES[kind].hue,
      0.72,
      theme.appearance === "light" ? 0.45 : 0.68,
    );
  const lines: string[] = [];
  const write = (text: string) => lines.push(...wrapTextWithAnsi(text, width));
  const writeColumns = (blocks: readonly string[][]) => {
    for (let index = 0; index < blocks.length; index += columns) {
      const left = blocks[index]!;
      const right = columns === 2 ? blocks[index + 1] : undefined;
      lines.push("");
      if (!right) {
        lines.push(...left);
        continue;
      }
      for (let row = 0; row < Math.max(left.length, right.length); row++) {
        lines.push(
          truncateToWidth(left[row] ?? "", sectionWidth, "", true) +
            " ".repeat(gap) +
            (right[row] ?? ""),
        );
      }
    }
  };
  const notes = (...texts: string[]) => {
    lines.push("");
    for (const text of texts) write(theme.fg("muted", text));
  };
  const table = (rows: ContextRow[]) =>
    lines.push(...contextTable(rows, theme, width, report.contextWindow));
  const resourceCharacters = report.resources.reduce(
    (sum, resource) => sum + resource.characters,
    0,
  );
  const categories: ContextRow[] = [
    {
      label: `${CATEGORY_STYLES.prompt.icon} System prompt (other text)`,
      characters: report.prompt.characters - resourceCharacters,
      color: categoryColor("prompt"),
      depth: 0,
      emphasis: "group",
    },
    ...report.resources.map((resource): ContextRow => ({
      label: `${CATEGORY_STYLES[resource.kind].icon} ${resource.label}`,
      characters: resource.characters,
      color: categoryColor(resource.kind),
      depth: 0,
      emphasis: "group",
    })),
    {
      label: `${CATEGORY_STYLES.tools.icon} Tool definitions`,
      characters: report.tools.characters,
      color: categoryColor("tools"),
      depth: 0,
      emphasis: "group",
    },
  ];
  const total = report.prompt.characters + report.tools.characters;
  const remaining =
    report.contextWindow === undefined
      ? undefined
      : Math.max(0, report.contextWindow - estimateTokens(total)) * 4;

  write(theme.fg("accent", theme.bold("󰓅  BASE CONTEXT")));
  lines.push(theme.fg("borderMuted", "━".repeat(width)), "");
  write(`${report.agent} · ${report.model}`);
  write(
    report.capturedAt
      ? `Captured ${report.capturedAt} · frozen baseline, not live session usage`
      : "Preview · prompt rendering and registered active tool definitions",
  );
  notes(
    "Rough estimate: characters ÷ 4, not model-tokenizer or billing counts.",
  );

  const contextWindow = report.contextWindow;
  const windowFits =
    contextWindow !== undefined &&
    contextWindow > 0 &&
    total <= contextWindow * 4;
  const barWidth = windowFits ? sectionWidth : width;
  const bars: string[][] = [];
  if (windowFits) {
    bars.push([
      ...wrapTextWithAnsi(
        theme.bold(`Context window · ${contextWindow.toLocaleString()} tokens`),
        barWidth,
      ),
      renderBudgetBar(
        [
          ...categories,
          {characters: contextWindow * 4 - total, color: "muted"},
        ],
        theme,
        barWidth,
      ),
    ]);
  } else if (
    contextWindow !== undefined &&
    contextWindow !== 0 &&
    total > contextWindow * 4
  ) {
    lines.push("");
    write(
      theme.fg("warning", "Estimated baseline exceeds the context window."),
    );
  }
  bars.push([
    ...wrapTextWithAnsi(
      theme.bold("Baseline composition (magnified)"),
      barWidth,
    ),
    renderBudgetBar(categories, theme, barWidth),
  ]);
  writeColumns(bars);
  lines.push("");
  table([
    {
      label: "󰓅 Baseline total",
      characters: total,
      color: "text",
      depth: 0,
      emphasis: "total",
    },
    ...categories,
    ...(remaining === undefined
      ? []
      : [
          {
            label: "░ Remaining after baseline",
            characters: remaining,
            color: "muted",
            depth: 0,
            emphasis: "total",
          } satisfies ContextRow,
        ]),
  ]);
  notes(
    "Window percentages use the full context window. Budget categories do not overlap.",
  );

  const section = (
    kind: keyof typeof CATEGORY_STYLES,
    title: string,
    cost: ContextCost,
    remainderLabel: string,
  ) => {
    const color = categoryColor(kind);
    return [
      truncateToWidth(
        theme.style(`${CATEGORY_STYLES[kind].icon}  ${title}`, {
          fg: color,
          bold: true,
        }),
        sectionWidth,
        "…",
      ),
      ...contextTable(
        contextTree({...cost, label: "Total"}, color, remainderLabel),
        theme,
        sectionWidth,
        report.contextWindow,
      ),
    ];
  };
  const sections = [
    section("prompt", "Prompt sources · inclusive", report.prompt, "Own text"),
    section(
      "tools",
      "Tool definitions",
      {
        ...report.tools,
        children: report.tools.children.toSorted(
          (a, b) =>
            b.characters - a.characters || a.label.localeCompare(b.label),
        ),
      },
      "Declaration framing",
    ),
    ...report.resources.map((resource) =>
      section(resource.kind, resource.label, resource, "Entry framing"),
    ),
  ];
  writeColumns(sections);
  notes(
    "Prompt source totals include child templates and resource entries. Only unchanged text receives source attribution.",
    "Resource entries include markup. Skill and subagent listings do not load full bodies. Tools include schemas and inline code-mode catalogs.",
    "Excludes conversation, tool results, thinking, and output reserves. Names truncate to fit. Estimates round independently.",
    ...report.notes,
    "Use /ag-context capture to refresh through a confirmed model turn.",
  );
  return lines.join("\n");
}

function contextTree(
  cost: ContextCost,
  color: ContextColor,
  remainderLabel: string,
  depth = 0,
): ContextRow[] {
  let emphasis: ContextRow["emphasis"] = "item";
  if (depth === 0) {
    emphasis = "total";
  } else if (cost.children.length > 0) {
    emphasis = "group";
  }
  const rows: ContextRow[] = [
    {
      label: cost.label,
      characters: cost.characters,
      color: depth === 0 ? color : "text",
      depth,
      emphasis,
    },
  ];
  if (cost.children.length > 0) {
    const own =
      cost.characters -
      cost.children.reduce((sum, child) => sum + child.characters, 0);
    if (own > 0)
      rows.push({
        label: remainderLabel,
        characters: own,
        color: "muted",
        depth: depth + 1,
        emphasis: "item",
      });
    for (const child of cost.children)
      rows.push(...contextTree(child, color, remainderLabel, depth + 1));
  }
  return rows;
}

/**
 * One palette serves the bars, budget legend, section headers, and detail
 * totals.
 */
function renderBudgetBar(
  segments: readonly {characters: number; color: ContextColor}[],
  theme: Theme,
  width: number,
) {
  const total = segments.reduce((sum, segment) => sum + segment.characters, 0);
  if (total === 0) return theme.fg("muted", "░".repeat(width));
  const allocations = segments.map((segment) => {
    const exact = (segment.characters / total) * width;
    return {...segment, cells: Math.floor(exact), remainder: exact % 1};
  });
  const remaining =
    width - allocations.reduce((sum, segment) => sum + segment.cells, 0);
  const ranked = allocations.toSorted((a, b) => b.remainder - a.remainder);
  for (let index = 0; index < remaining; index++) ranked[index]!.cells++;
  return allocations
    .map(({color, cells}) =>
      theme.style((color === "muted" ? "░" : "█").repeat(cells), {fg: color}),
    )
    .join("");
}

function contextTable(
  rows: readonly ContextRow[],
  theme: Theme,
  width: number,
  contextWindow: number | undefined,
): string[] {
  const values = rows.map((row) => ({
    row,
    tokens: `~${estimateTokens(row.characters).toLocaleString()}`,
    percent: windowPercent(row.characters, contextWindow),
  }));
  const paint = (text: string, row: ContextRow) =>
    theme.style(text, {fg: row.color, bold: row.emphasis !== "item"});
  if (width < 36) {
    return values.flatMap(({row, tokens, percent}, index) => {
      const indent = " ".repeat(Math.min(2 + row.depth * 2, width - 1));
      return [
        ...(index > 0 && row.emphasis === "total" ? [""] : []),
        ...wrapTextWithAnsi(paint(`${tokens}  ${percent}`, row), width),
        paint(indent + resourceLabel(row.label, width - indent.length), row),
      ];
    });
  }

  const tokenWidth = Math.max(
    8,
    ...values.map(({tokens}) => visibleWidth(tokens)),
  );
  const percentWidth = Math.max(
    6,
    ...values.map(({percent}) => visibleWidth(percent)),
  );
  const columns = [
    tokenWidth,
    percentWidth,
    width - tokenWidth - percentWidth - 10,
  ];
  const border = (left: string, join: string, right: string) =>
    theme.fg(
      "borderMuted",
      left + columns.map((size) => "─".repeat(size + 2)).join(join) + right,
    );
  const edge = theme.fg("borderMuted", "│");
  const cells = (texts: readonly string[]) =>
    edge +
    texts
      .map((text, index) => {
        const padding = " ".repeat(
          Math.max(0, columns[index]! - visibleWidth(text)),
        );
        return index < 2 ? ` ${padding}${text} ` : ` ${text}${padding} `;
      })
      .join(edge) +
    edge;
  const lines = [
    border("┌", "┬", "┐"),
    cells(
      ["Tokens", "Window", "Resource"].map((text) =>
        theme.fg("text", theme.bold(text)),
      ),
    ),
    border("├", "┼", "┤"),
  ];

  for (const [index, {row, tokens, percent}] of values.entries()) {
    if (row.emphasis === "total" && index > 0)
      lines.push(border("├", "┼", "┤"));
    const indent = " ".repeat(Math.min(row.depth * 2, columns[2]! - 1));
    lines.push(
      cells([
        paint(tokens, row),
        paint(percent, row),
        indent +
          paint(resourceLabel(row.label, columns[2]! - indent.length), row),
      ]),
    );
    if (row.emphasis === "total" && index < values.length - 1)
      lines.push(border("├", "┼", "┤"));
  }
  lines.push(border("└", "┴", "┘"));
  return lines;
}

function windowPercent(characters: number, contextWindow: number | undefined) {
  if (
    contextWindow === undefined ||
    contextWindow === 0 ||
    Number.isNaN(contextWindow)
  ) {
    return "—";
  }
  const percent = (characters / 4 / contextWindow) * 100;
  return percent > 0 && percent < 0.1 ? "<0.1%" : `${percent.toFixed(1)}%`;
}

function estimateTokens(characters: number) {
  return Math.ceil(characters / 4);
}

function resourceLabel(label: string, width: number) {
  const home = homedir();
  const text = label.startsWith(`${home}${path.sep}`)
    ? `~${label.slice(home.length)}`
    : label;
  const length = visibleWidth(text);
  if (length <= width) return text;
  // Keep the filename when a source path cannot fit in its column.
  if (text.includes(path.sep) && width > 1) {
    return `…${sliceByColumn(text, length - width + 1, width - 1, true)}`;
  }
  return truncateToWidth(text, width, "…");
}
