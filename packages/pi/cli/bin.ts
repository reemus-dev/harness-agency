#!/usr/bin/env node

// The `pi-agency` command. It ships none of Pi's packages, so before the CLI
// loads it points their imports at the Pi this machine runs.

import {registerHooks} from "node:module";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {findPiPackageDir} from "./pi-location.js";

const PI_PACKAGES = /^(?:@earendil-works\/|typebox(?:\/|$))/u;

// The build writes every output file beside this one.
const OWN_FILES = pathToFileURL(`${import.meta.dirname}${path.sep}`).href;

const piPackageDir = findPiPackageDir(process.env);
if (piPackageDir) {
  const piPackage = pathToFileURL(path.join(piPackageDir, "package.json")).href;

  registerHooks({
    resolve(specifier, context, nextResolve) {
      const fromOwnFile = context.parentURL?.startsWith(OWN_FILES) === true;
      if (!fromOwnFile || !PI_PACKAGES.test(specifier)) {
        return nextResolve(specifier, context);
      }
      // Resolving from inside Pi's package finds Pi and its dependencies.
      return nextResolve(specifier, {...context, parentURL: piPackage});
    },
  });
}

try {
  await import("./cli.js");
} catch (error) {
  if (!isMissingPiPackage(error)) throw error;

  process.stderr.write(
    "error: pi-agency could not find Pi's packages. It looks for the Pi that " +
      "`pi` on PATH runs, then for a copy installed beside pi-agency. " +
      "Install Pi, or set PI_PACKAGE_DIR to its package folder.\n",
  );
  process.exitCode = 1;
}

function isMissingPiPackage(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "ERR_MODULE_NOT_FOUND" &&
    /@earendil-works\/|typebox/u.test(error.message)
  );
}
