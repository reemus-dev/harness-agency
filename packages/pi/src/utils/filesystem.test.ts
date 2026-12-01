import {homedir} from "node:os";
import path from "node:path";
import {expect, test} from "vitest";
import {expandPath} from "./filesystem.js";

test("expandPath expands shell-style user paths and normalizes human input", () => {
  expect(expandPath("@~/file\u00A0name.txt")).toBe(
    path.join(homedir(), "file name.txt"),
  );
});
