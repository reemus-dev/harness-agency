import path from "node:path";
import {describe, expect, test} from "vitest";
import {resolveAgencyModeConfig} from "./mode.js";

describe("resolveAgencyModeConfig", () => {
  test("no subagent id env means primary mode and ignores subagent env vars", () => {
    expect(
      resolveAgencyModeConfig({
        AGENCY_CONTROL_SOCKET: "relative/never-validated.sock",
        AGENCY_PARENT_SESSION_ID: "ignored-parent",
      }),
    ).toEqual({kind: "primary"});
  });

  test("a pi started from a subagent's shell is primary, since the subagent id belongs to another process", () => {
    const root = path.parse(process.cwd()).root;
    const subagentEnv = {
      AGENCY_SUBAGENT_ID: "scout",
      AGENCY_CONTROL_SOCKET: path.join(root, "tmp", "agency.sock"),
    };

    expect(
      resolveAgencyModeConfig({
        ...subagentEnv,
        AGENCY_SUBAGENT_PID: String(process.pid + 1),
      }),
    ).toEqual({kind: "primary"});
    expect(
      resolveAgencyModeConfig({
        ...subagentEnv,
        AGENCY_SUBAGENT_PID: String(process.pid),
      }),
    ).toMatchObject({kind: "subagent", agentId: "scout"});
  });

  test("selects a primary startup agent from the environment", () => {
    expect(
      resolveAgencyModeConfig({AGENCY_AGENT_ID: "  general-v1  "}),
    ).toEqual({
      kind: "primary",
      agentId: "general-v1",
    });
  });

  test("treats a blank primary agent id as unset", () => {
    expect(resolveAgencyModeConfig({AGENCY_AGENT_ID: "   "})).toEqual({
      kind: "primary",
    });
  });

  test("captures primary model and thinking CLI arguments", () => {
    expect(
      resolveAgencyModeConfig({}, [
        "--model",
        "anthropic/claude",
        "--thinking",
        "high",
      ]),
    ).toEqual({
      kind: "primary",
      startupCli: {model: "anthropic/claude", thinking: "high"},
    });
  });

  test("a subagent id plus an absolute control socket env var is a subagent mode", () => {
    const root = path.parse(process.cwd()).root;
    const controlSocketPath = path.join(root, "tmp", "agency.sock");

    expect(
      resolveAgencyModeConfig(
        {
          AGENCY_AGENT_ID: "general-v1",
          AGENCY_SUBAGENT_ID: "scout",
          AGENCY_CONTROL_SOCKET: controlSocketPath,
          AGENCY_PARENT_SESSION_ID: "parent-session",
        },
        ["--model", "anthropic/ignored"],
      ),
    ).toEqual({
      kind: "subagent",
      agentId: "scout",
      parentSessionId: "parent-session",
      controlSocketPath,
    });
  });

  test("manual subagents have no parent session or control socket", () => {
    expect(resolveAgencyModeConfig({AGENCY_SUBAGENT_ID: "scout"})).toEqual({
      kind: "subagent",
      agentId: "scout",
      parentSessionId: null,
      controlSocketPath: undefined,
    });
  });

  test("rejects a non-absolute control socket path", () => {
    expect(
      resolveAgencyModeConfig({
        AGENCY_SUBAGENT_ID: "scout",
        AGENCY_CONTROL_SOCKET: "relative/agency.sock",
      }),
    ).toMatchObject({
      kind: "subagent-invalid",
      reason: expect.stringContaining("AGENCY_CONTROL_SOCKET"),
    });
  });

  test("treats a blank subagent id env var as primary", () => {
    expect(resolveAgencyModeConfig({AGENCY_SUBAGENT_ID: "   "})).toMatchObject({
      kind: "primary",
    });
  });
});
