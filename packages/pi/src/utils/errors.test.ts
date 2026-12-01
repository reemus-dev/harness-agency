import {describe, expect, test} from "vitest";
import {errorMessage} from "./errors.js";

describe("errorMessage", () => {
  test("extracts messages from common error shapes", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("boom")).toBe("boom");
    expect(errorMessage({message: "boom"})).toBe("boom");
    expect(errorMessage({msg: "boom"})).toBe("boom");
    expect(errorMessage({error: {message: "boom"}})).toBe("boom");
    expect(errorMessage({err: {msg: "boom"}})).toBe("boom");
  });

  test("falls back for nullish and structured values", () => {
    expect(errorMessage(null)).toBe("Unknown error without message");
    expect(errorMessage({code: "ENOENT"})).toBe('{"code":"ENOENT"}');
  });
});
