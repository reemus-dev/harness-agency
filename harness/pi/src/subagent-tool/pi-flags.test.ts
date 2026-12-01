import {expect, test} from "vitest";
import {parsePiArgs} from "./pi-flags.js";

test("reads the model and thinking level that extra flags select", () => {
  expect(
    parsePiArgs(["--model", "other/model", "--thinking", "low"]),
  ).toMatchObject({model: "other/model", thinking: "low"});
});

test.each([
  [["--session", "other.jsonl"], "Agency controls --session"],
  [["--mode", "json", "-p"], "Agency controls --mode, --print"],
  [["extra prompt"], "Prompt arguments are not accepted"],
  [["--thinking", "bogus"], 'Invalid thinking level "bogus"'],
])("rejects Pi flags %j", (piArgs, message) => {
  expect(() => parsePiArgs(piArgs)).toThrow(message);
});
