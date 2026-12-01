import {describe, expect, test} from "vitest";
import {renderYaml} from "./text.js";

describe("renderYaml", () => {
  test("renders cleaned YAML without wrapping", () => {
    expect(renderYaml({text: " one\n two "})).toBe("text: one two\n");
  });
});
