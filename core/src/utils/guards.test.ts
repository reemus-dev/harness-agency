import {expect, test} from "vitest";
import {isRecord} from "./guards.js";

test("isRecord identifies non-null records", () => {
  expect(isRecord({value: 1})).toBe(true);
  expect(isRecord([])).toBe(false);
  expect(isRecord(null)).toBe(false);
  expect(isRecord("value")).toBe(false);
});
