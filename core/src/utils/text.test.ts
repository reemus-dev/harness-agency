import {describe, expect, test} from "vitest";
import {escapeXml, renderYaml} from "./text.js";

describe("escapeXml", () => {
  test("escapes XML special characters", () => {
    expect(escapeXml(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&apos;");
  });
});

describe("renderYaml", () => {
  test("renders cleaned YAML without wrapping", () => {
    expect(renderYaml({text: " one\n two "})).toBe("text: one two\n");
  });
});
