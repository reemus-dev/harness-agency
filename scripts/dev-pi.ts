// Starts Pi with the Agency extension that AGENCY_PI_EXTENSION names in place
// of the installed one, and every other extension as configured. Pi has no
// flag that leaves out one package, so Pi's own discovery lists the rest, as it
// does for a subagent. Run it through `mise run dev:pi`.

import {spawn} from "node:child_process";
import {piPreflight} from "../harness/pi/cli/pi-preflight.js";
import {
  AGENCY_CONTROL_SOCKET_ENV,
  AGENCY_END_FILE_ENV,
  AGENCY_PARENT_SESSION_ID_ENV,
  AGENCY_PI_EXTENSION_ENV,
  AGENCY_SUBAGENT_ID_ENV,
} from "../harness/pi/src/constants.js";
import {subagentAgency} from "../harness/pi/src/package-dir.js";

const agency = subagentAgency();
if (!agency.replaceInstalledAgency) {
  throw new TypeError(`Set ${AGENCY_PI_EXTENSION_ENV} to an Agency extension.`);
}

// Started from a subagent's shell, Pi would otherwise take over that
// subagent's run.
for (const name of [
  AGENCY_SUBAGENT_ID_ENV,
  AGENCY_CONTROL_SOCKET_ENV,
  AGENCY_END_FILE_ENV,
  AGENCY_PARENT_SESSION_ID_ENV,
]) {
  delete process.env[name];
}

// Discovery reads trust and offline mode from the same arguments Pi gets.
const piArgs = process.argv.slice(2);
const {extensions} = await piPreflight({
  cwd: process.cwd(),
  ...agency,
  selection: {base: "default"},
  flags: piArgs,
  piArgs: [],
});

const pi = spawn(
  "pi",
  [
    ...extensions.argv,
    ...(extensions.trustFlag ? [extensions.trustFlag] : []),
    ...piArgs,
  ],
  {stdio: "inherit"},
);

// The terminal sends an interrupt to Pi too, and Pi decides what it means.
process.on("SIGINT", () => {});
for (const signal of ["SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    pi.kill(signal);
  });
}

pi.on("exit", (code, signal) => {
  if (signal === null) process.exit(code ?? 1);
  // End the same way Pi did, so the caller sees its signal.
  process.removeAllListeners(signal);
  process.kill(process.pid, signal);
});
