import {describe, expect, test} from "vitest";
import {detectLaunchKind} from "./registry.js";

describe("detectLaunchKind", () => {
  test.each([
    {caller: "Rex", env: {REX_BLOCK: "block:a"}, kind: "rex"},
    {caller: "Herdr", env: {HERDR_ENV: "1"}, kind: "herdr"},
    {
      caller: "Herdr and Rex",
      env: {HERDR_ENV: "1", REX_BLOCK: "block:a"},
      kind: "rex",
    },
    {caller: "no multiplexer", env: {}, kind: "herdr"},
  ])("launches in $kind for a caller in $caller", ({env, kind}) => {
    expect(detectLaunchKind(env)).toBe(kind);
  });
});
