import {describe, expect, it} from "vitest";
import {formatColumnLine, formatColumnLines} from "./columns.js";

describe("TUI column formatting", () => {
  it("pads rows to shared column widths", () => {
    expect(
      formatColumnLines([
        ["read", "Current [ALLOW]", "|", "Default [ALLOW]"],
        ["write", "Current [ASK]", "|", "Default [ASK]"],
      ]),
    ).toEqual([
      "read   Current [ALLOW]  |  Default [ALLOW]",
      "write  Current [ASK]    |  Default [ASK]",
    ]);
  });

  it("pads based on visible width when cells contain ANSI codes", () => {
    expect(formatColumnLine(["\u001B[31mred\u001B[39m", "next"], [5, 4])).toBe(
      "\u001B[31mred\u001B[39m    next",
    );
  });
});
