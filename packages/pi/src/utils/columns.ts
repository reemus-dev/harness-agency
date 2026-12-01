import {visibleWidth} from "@earendil-works/pi-tui";

export type ColumnAlignment = "left" | "right";

export type ColumnFormat = {
  align?: ColumnAlignment;
  width?: number;
};

export type FormatColumnOptions = {
  columns?: readonly ColumnFormat[];
  gap?: string;
  trimEnd?: boolean;
};

const DEFAULT_GAP = "  ";

export function formatColumnLines(
  rows: readonly (readonly string[])[],
  opts: FormatColumnOptions = {},
): string[] {
  const widths = resolveColumnWidths(rows, opts.columns ?? []);
  return rows.map((row) => formatColumnLine(row, widths, opts));
}

export function formatColumnLine(
  cells: readonly string[],
  widths: readonly number[],
  opts: FormatColumnOptions = {},
): string {
  const gap = opts.gap ?? DEFAULT_GAP;
  const line = cells
    .map((cell, index) =>
      padCell(cell, widths[index] ?? visibleWidth(cell), {
        align: opts.columns?.[index]?.align,
      }),
    )
    .join(gap);

  return opts.trimEnd === false ? line : line.trimEnd();
}

function resolveColumnWidths(
  rows: readonly (readonly string[])[],
  columns: readonly ColumnFormat[],
): number[] {
  const columnCount = Math.max(
    columns.length,
    ...rows.map((row) => row.length),
  );

  return Array.from({length: columnCount}, (_value, index) => {
    const configuredWidth = columns[index]?.width;
    if (configuredWidth !== undefined) return configuredWidth;

    return Math.max(0, ...rows.map((row) => visibleWidth(row[index] ?? "")));
  });
}

function padCell(
  value: string,
  width: number,
  opts: {align?: ColumnAlignment},
): string {
  const padding = Math.max(0, width - visibleWidth(value));
  const spaces = " ".repeat(padding);

  return opts.align === "right" ? `${spaces}${value}` : `${value}${spaces}`;
}
