import {userInfo} from "node:os";
import path from "node:path";
import type {SubagentLaunchRequest} from "./launcher.js";

const ENV_COMMAND = "/usr/bin/env";
const LOGIN_SHELL_SCRIPT = 'exec "$@"';
const SUPPORTED_LOGIN_SHELLS = new Set([
  "bash",
  "dash",
  "ksh",
  "mksh",
  "sh",
  "zsh",
]);

/**
 * Builds the child environment through the account login shell, matching a
 * fresh terminal without copying the primary Pi process environment. The outer
 * shell only captures startup stderr. Both shells exec away so the
 * multiplexer's direct child lifetime remains aligned with the real child.
 * Throws for an unsupported shell, so launchers call it before creating any
 * multiplexer state.
 */
export function buildLaunchArgv(
  request: SubagentLaunchRequest,
  loginShellPath = accountLoginShell(),
): string[] {
  assertSupportedLoginShell(loginShellPath);
  const {env, argv, command} = request.command;
  const {stderrLogPath} = request.details;

  const subagentEnv = Object.entries(env);
  const subagentEnvEntries = subagentEnv.map(
    ([key, value]) => `${key}=${value}`,
  );

  const piArgv =
    subagentEnv.length === 0
      ? [command, ...argv]
      : [ENV_COMMAND, ...subagentEnvEntries, command, ...argv];
  const loginShellArgv = [
    loginShellPath,
    "-lc",
    LOGIN_SHELL_SCRIPT,
    loginShellPath,
    ...piArgv,
  ];
  const stderrScript = `exec "$@" 2> ${stderrLogPath}`;
  return ["sh", "-c", stderrScript, "sh", ...loginShellArgv];
}

function accountLoginShell(): string {
  return userInfo().shell || "/bin/sh";
}

function assertSupportedLoginShell(shellPath: string): void {
  const shell = path.basename(shellPath);
  if (!SUPPORTED_LOGIN_SHELLS.has(shell)) {
    throw new TypeError(
      `Unsupported account login shell for Agency subagents: ${shellPath}. Supported shells: ${[...SUPPORTED_LOGIN_SHELLS].join(", ")}`,
    );
  }
}
