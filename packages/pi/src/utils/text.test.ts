import {describe, expect, test} from "vitest";
import {escapeXml} from "./text.js";

describe("escapeXml", () => {
  test("escapes XML special characters", () => {
    expect(escapeXml(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&apos;");
  });
});
