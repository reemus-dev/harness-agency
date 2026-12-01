import {realpathSync} from "node:fs";
import {findPackageJSON} from "node:module";
import path from "node:path";
import {pathToFileURL} from "node:url";

const PI_PACKAGE_NAME = "@earendil-works/pi-coding-agent";
const PI_COMMAND = "pi";

/**
 * The package folder of the Pi this machine runs, so the CLI reads the same Pi
 * code as the sessions it starts. `PI_PACKAGE_DIR`, which Pi itself honours,
 * wins. Otherwise the first `pi` on `PATH` that leads to a Pi package does.
 */
export function findPiPackageDir(env: NodeJS.ProcessEnv): string | undefined {
  const override = env.PI_PACKAGE_DIR?.trim();
  if (override) {
    const packageDir = piPackageDirFrom(path.join(override, "package.json"));
    if (packageDir) return packageDir;
  }

  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;

    const packageDir = piPackageDirFrom(path.join(dir, PI_COMMAND));
    if (packageDir) return packageDir;
  }
  return undefined;
}

/**
 * Resolves the Pi package as Node would from the file's real location. That
 * covers a command linked into the package and a wrapper script in a
 * `node_modules/.bin` beside it. A version manager's shim leads nowhere.
 */
function piPackageDirFrom(file: string): string | undefined {
  try {
    const manifest = findPackageJSON(
      PI_PACKAGE_NAME,
      pathToFileURL(realpathSync(file)),
    );
    // Pi's own dependencies resolve from its real folder, not from a link.
    return manifest ? realpathSync(path.dirname(manifest)) : undefined;
  } catch {
    return undefined;
  }
}
